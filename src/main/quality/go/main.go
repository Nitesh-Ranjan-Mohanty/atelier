// Analyzer for Go source, run by Atelier. It reads [{path, text, test}] on stdin and writes the
// findings, metrics and token hashes for each file. It only parses; it never builds or runs code.
package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/scanner"
	"go/token"
	"hash/fnv"
	"io"
	"os"
	"regexp"
	"strings"
)

type input struct {
	Path string `json:"path"`
	Text string `json:"text"`
	Test bool   `json:"test"`
}

type issue struct {
	Rule    string `json:"rule"`
	Line    int    `json:"line"`
	Col     int    `json:"col"`
	EndCol  int    `json:"endCol,omitempty"`
	Message string `json:"message"`
}

type result struct {
	Path       string   `json:"path"`
	Issues     []issue  `json:"issues"`
	Functions  int      `json:"functions"`
	Cyclomatic int      `json:"cyclomatic"`
	Cognitive  int      `json:"cognitive"`
	TokLines   []int    `json:"tl"`
	TokHash    []uint32 `json:"th"`
	Error      string   `json:"error,omitempty"`
}

const (
	maxCognitive = 15
	maxParams    = 7
	maxLines     = 100
	maxNesting   = 4
	maxFileLines = 1000
)

var testRules = map[string]bool{"identical-conditions": true, "duplicate-branch": true, "self-compare": true, "unreachable-code": true, "defer-in-loop": true}
var uncheckedNames = map[string]bool{"Close": true, "Flush": true, "Sync": true, "Rollback": true, "Commit": true, "Remove": true, "RemoveAll": true, "Mkdir": true, "MkdirAll": true, "Chmod": true, "Chdir": true, "Setenv": true, "Unsetenv": true, "Rename": true, "Truncate": true}
var todoWord = regexp.MustCompile(`\b(TODO|FIXME|XXX|HACK)\b`)
var secretyName = regexp.MustCompile(`(?i)token|secret|passw|nonce|salt|session|apikey`)

func main() {
	data, err := io.ReadAll(os.Stdin)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	var files []input
	if err := json.Unmarshal(data, &files); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	out := make([]result, 0, len(files))
	for _, f := range files {
		out = append(out, analyze(f))
	}
	enc := json.NewEncoder(os.Stdout)
	if err := enc.Encode(out); err != nil {
		os.Exit(2)
	}
}

type state struct {
	in        input
	fset      *token.FileSet
	file      *ast.File
	res       *result
	pkgMain   bool
	strs      map[string][]token.Pos
	sanitized map[string]bool
}

func (s *state) add(rule string, from, to token.Pos, msg string) {
	if s.in.Test && !testRules[rule] {
		return
	}
	a := s.fset.Position(from)
	e := s.fset.Position(to)
	end := 0
	if to.IsValid() && e.Line == a.Line {
		end = e.Column - 1
	}
	s.res.Issues = append(s.res.Issues, issue{Rule: rule, Line: a.Line, Col: a.Column - 1, EndCol: end, Message: msg})
}

func (s *state) text(n ast.Node) string {
	return s.in.Text[s.fset.Position(n.Pos()).Offset:s.fset.Position(n.End()).Offset]
}

func analyze(in input) result {
	res := result{Path: in.Path, Issues: []issue{}}
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, in.Path, in.Text, parser.ParseComments|parser.SkipObjectResolution)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	s := &state{in: in, fset: fset, file: file, res: &res, pkgMain: file.Name.Name == "main", strs: map[string][]token.Pos{}, sanitized: map[string]bool{}}
	s.notesSanitized()
	s.tokens()
	s.comments()
	s.imports()
	s.walk()
	for _, decl := range file.Decls {
		if fn, ok := decl.(*ast.FuncDecl); ok && fn.Body != nil {
			s.function(fn)
		}
	}
	for text, at := range s.strs {
		if len(at) >= 5 {
			s.add("duplicate-string", at[0], at[0]+token.Pos(len(text)+2), fmt.Sprintf("The text %q appears %d times. Use a constant.", clip(text, 30), len(at)))
		}
	}
	return res
}

func clip(t string, n int) string {
	if len(t) > n {
		return t[:n] + "…"
	}
	return t
}

func (s *state) tokens() {
	f := s.fset.AddFile(s.in.Path+"#tokens", -1, len(s.in.Text))
	var sc scanner.Scanner
	sc.Init(f, []byte(s.in.Text), nil, 0)
	for {
		pos, tok, lit := sc.Scan()
		if tok == token.EOF {
			break
		}
		if tok == token.SEMICOLON && lit == "\n" {
			continue
		}
		if lit == "" {
			lit = tok.String()
		}
		h := fnv.New32a()
		h.Write([]byte(lit))
		s.res.TokLines = append(s.res.TokLines, f.Position(pos).Line)
		s.res.TokHash = append(s.res.TokHash, h.Sum32())
	}
	if !s.in.Test && len(uniqueLines(s.res.TokLines)) > maxFileLines {
		s.add("file-length", s.file.Pos(), s.file.Pos(), fmt.Sprintf("This file has %d lines of code, over the allowed %d.", len(uniqueLines(s.res.TokLines)), maxFileLines))
	}
}

func uniqueLines(lines []int) map[int]bool {
	m := map[int]bool{}
	for _, l := range lines {
		m[l] = true
	}
	return m
}

func (s *state) comments() {
	for _, group := range s.file.Comments {
		for _, c := range group.List {
			if m := todoWord.FindStringIndex(c.Text); m != nil {
				s.add("todo", c.Pos()+token.Pos(m[0]), c.End(), clip(strings.TrimSpace(strings.TrimLeft(c.Text[m[0]:], "/* ")), 80))
			}
		}
	}
}

func (s *state) imports() {
	for _, im := range s.file.Imports {
		path := strings.Trim(im.Path.Value, "\"`")
		switch path {
		case "crypto/md5", "crypto/sha1", "crypto/des", "crypto/rc4":
			s.add("weak-hash", im.Pos(), im.End(), fmt.Sprintf("%s is not safe for passwords or signatures.", path))
		case "math/rand", "math/rand/v2":
			if secretyName.MatchString(s.in.Text) {
				s.add("insecure-random", im.Pos(), im.End(), "math/rand is predictable, and this file handles tokens or secrets. Use crypto/rand.")
			}
		}
	}
}

func isCall(n ast.Node, pkg, name string) bool {
	c, ok := n.(*ast.CallExpr)
	if !ok {
		return false
	}
	sel, ok := c.Fun.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	x, ok := sel.X.(*ast.Ident)
	return ok && x.Name == pkg && (name == "" || sel.Sel.Name == name)
}

func isStringLit(e ast.Expr) bool {
	l, ok := e.(*ast.BasicLit)
	return ok && l.Kind == token.STRING
}

var safeName = regexp.MustCompile(`(?i)table|schema|column|collection|ident|^(limit|offset|order|sort)`)

// safe reports an operand that cannot carry input: a literal, a number, a name that is a table
// or column, or text the driver has quoted as an identifier.
func (s *state) safe(e ast.Expr) bool {
	switch x := e.(type) {
	case *ast.BasicLit:
		return true
	case *ast.Ident:
		return safeName.MatchString(x.Name) || s.sanitized[x.Name] || x.Name == "true" || x.Name == "false"
	case *ast.SelectorExpr:
		return safeName.MatchString(x.Sel.Name)
	case *ast.ParenExpr:
		return s.safe(x.X)
	case *ast.BinaryExpr:
		return s.safe(x.X) && s.safe(x.Y)
	case *ast.CallExpr:
		if sel, ok := x.Fun.(*ast.SelectorExpr); ok {
			switch sel.Sel.Name {
			case "Sanitize", "QuoteIdentifier", "Itoa", "FormatInt", "FormatFloat", "FormatBool", "Quote":
				return true
			}
		}
	}
	return false
}

// joined is text built with + or Sprintf from something that is not a constant.
func (s *state) joined(e ast.Expr) bool {
	switch x := e.(type) {
	case *ast.BinaryExpr:
		if x.Op == token.ADD && (isStringLit(x.X) || isStringLit(x.Y)) {
			return !s.safe(x)
		}
		return false
	case *ast.CallExpr:
		if isCall(x, "fmt", "Sprintf") && len(x.Args) > 1 {
			for _, a := range x.Args[1:] {
				if !s.safe(a) {
					return true
				}
			}
		}
	}
	return false
}

// notesSanitized remembers names set from a quoting call, such as table := pgx.Identifier{t}.Sanitize().
func (s *state) notesSanitized() {
	ast.Inspect(s.file, func(n ast.Node) bool {
		if a, ok := n.(*ast.AssignStmt); ok && len(a.Lhs) == len(a.Rhs) {
			for i, r := range a.Rhs {
				if c, ok := r.(*ast.CallExpr); ok {
					if sel, ok := c.Fun.(*ast.SelectorExpr); ok && (sel.Sel.Name == "Sanitize" || sel.Sel.Name == "QuoteIdentifier") {
						if id, ok := a.Lhs[i].(*ast.Ident); ok {
							s.sanitized[id.Name] = true
						}
					}
				}
			}
		}
		return true
	})
}

func (s *state) walk() {
	var stack []ast.Node
	ast.Inspect(s.file, func(n ast.Node) bool {
		if n == nil {
			stack = stack[:len(stack)-1]
			return true
		}
		stack = append(stack, n)
		switch x := n.(type) {
		case *ast.BlockStmt:
			s.unreachable(x.List)
			if len(x.List) == 0 && len(stack) > 1 {
				s.emptyBlock(x, stack[len(stack)-2])
			}
		case *ast.CaseClause:
			s.unreachable(x.Body)
		case *ast.IfStmt:
			s.ifStmt(x, stack)
		case *ast.BinaryExpr:
			s.binary(x)
		case *ast.DeferStmt:
			for i := len(stack) - 2; i >= 0; i-- {
				if _, ok := stack[i].(*ast.FuncLit); ok {
					break
				}
				if _, ok := stack[i].(*ast.FuncDecl); ok {
					break
				}
				_, loop := stack[i].(*ast.ForStmt)
				_, rng := stack[i].(*ast.RangeStmt)
				if loop || rng {
					s.add("defer-in-loop", x.Pos(), x.Pos()+5, "defer inside a loop runs when the function returns, not each turn.")
					break
				}
			}
		case *ast.ExprStmt:
			// Not "defer f.Close()", which is a different statement: a call whose error is dropped.
			if c, ok := x.X.(*ast.CallExpr); ok && !s.in.Test {
				if sel, ok := c.Fun.(*ast.SelectorExpr); ok && uncheckedNames[sel.Sel.Name] {
					s.add("unchecked-error", c.Pos(), c.End(), sel.Sel.Name+" can fail, and the error is dropped. Check it.")
				}
			}
		case *ast.KeyValueExpr:
			if k, ok := x.Key.(*ast.Ident); ok && k.Name == "InsecureSkipVerify" {
				if v, ok := x.Value.(*ast.Ident); ok && v.Name == "true" {
					s.add("tls-disabled", x.Pos(), x.End(), "InsecureSkipVerify turns certificate checking off.")
				}
			}
		case *ast.BasicLit:
			if x.Kind == token.STRING && !s.in.Test && len(stack) > 1 {
				if _, imp := stack[len(stack)-2].(*ast.ImportSpec); !imp {
					if _, field := stack[len(stack)-2].(*ast.Field); !field {
						v := strings.Trim(x.Value, "\"`")
						if len(v) >= 10 && !strings.ContainsAny(v, "\n") && !strings.Contains(v, "  ") {
							s.strs[v] = append(s.strs[v], x.Pos())
						}
						if len(v) > 9 && strings.HasPrefix(v, "http://") && !regexp.MustCompile(`^http://(localhost|127\.|0\.0\.0\.0|\[::1\]|[^/]*\.(local|test|example|invalid)\b|example\.|www\.w3\.org|schemas\.|purl\.org)`).MatchString(v) {
							s.add("http-url", x.Pos(), x.End(), "Use https:// instead of http://.")
						}
					}
				}
			}
		case *ast.CallExpr:
			s.call(x)
		}
		return true
	})
}

func (s *state) call(c *ast.CallExpr) {
	if id, ok := c.Fun.(*ast.Ident); ok && id.Name == "panic" && !s.pkgMain && !s.in.Test {
		name := ""
		for _, d := range s.file.Decls {
			if fn, ok := d.(*ast.FuncDecl); ok && fn.Pos() <= c.Pos() && c.Pos() <= fn.End() {
				name = fn.Name.Name
			}
		}
		if !strings.HasPrefix(strings.ToLower(name), "must") && name != "init" {
			s.add("panic-call", c.Pos(), c.Pos()+5, "A library should return an error instead of panicking.")
		}
	}
	if sel, ok := c.Fun.(*ast.SelectorExpr); ok {
		name := sel.Sel.Name
		if x, ok := sel.X.(*ast.Ident); ok && x.Name == "fmt" && strings.HasPrefix(name, "Print") && !s.pkgMain && !s.in.Test {
			s.add("debug-print", c.Pos(), c.End(), "fmt."+name+" in library code bypasses the logger.")
		}
		switch name {
		case "Query", "QueryRow", "Exec", "Prepare", "QueryContext", "QueryRowContext", "ExecContext", "PrepareContext", "Raw":
			for i := 0; i < len(c.Args) && i < 2; i++ {
				if s.joined(c.Args[i]) {
					s.add("sql-injection", c.Args[i].Pos(), c.Args[i].End(), "The query is built by joining text. Use placeholders and pass the values separately.")
					break
				}
			}
		case "ListenAndServe", "ListenAndServeTLS":
			if x, ok := sel.X.(*ast.Ident); ok && x.Name == "http" {
				s.add("http-no-timeout", c.Pos(), c.End(), "http."+name+" has no timeouts. Use an http.Server with ReadHeaderTimeout.")
			}
		case "Command", "CommandContext":
			if x, ok := sel.X.(*ast.Ident); ok && x.Name == "exec" {
				s.command(c, name == "CommandContext")
			}
		}
	}
}

func (s *state) command(c *ast.CallExpr, withContext bool) {
	args := c.Args
	if withContext && len(args) > 0 {
		args = args[1:]
	}
	if len(args) == 0 {
		return
	}
	if l, ok := args[0].(*ast.BasicLit); ok && l.Kind == token.STRING {
		shell := strings.Trim(l.Value, "\"")
		if (shell == "sh" || shell == "bash" || shell == "cmd" || shell == "powershell") && len(args) >= 3 && !isStringLit(args[len(args)-1]) {
			s.add("shell-command", c.Pos(), c.End(), "A shell runs a command built from variable text. Run the program directly with a fixed argument list.")
			return
		}
	}
	if s.joined(args[0]) {
		s.add("command-injection", args[0].Pos(), args[0].End(), "The program to run is built by joining text.")
	}
}

func (s *state) unreachable(list []ast.Stmt) {
	for i := 0; i < len(list)-1; i++ {
		jump := false
		switch x := list[i].(type) {
		case *ast.ReturnStmt:
			jump = true
		case *ast.BranchStmt:
			jump = x.Tok != token.FALLTHROUGH
		case *ast.ExprStmt:
			if c, ok := x.X.(*ast.CallExpr); ok {
				if id, ok := c.Fun.(*ast.Ident); ok && id.Name == "panic" {
					jump = true
				}
			}
		}
		if jump {
			if _, labeled := list[i+1].(*ast.LabeledStmt); !labeled {
				s.add("unreachable-code", list[i+1].Pos(), list[i+1].Pos()+3, "This code can never run: the statement above always leaves the block.")
			}
			return
		}
	}
}

func (s *state) emptyBlock(b *ast.BlockStmt, parent ast.Node) {
	switch parent.(type) {
	case *ast.IfStmt, *ast.ForStmt, *ast.RangeStmt, *ast.FuncDecl, *ast.SwitchStmt:
	default:
		return
	}
	if s.in.Test {
		return
	}
	for _, g := range s.file.Comments {
		if g.Pos() > b.Lbrace && g.End() < b.Rbrace {
			return
		}
	}
	s.add("empty-block", b.Lbrace, b.Rbrace+1, "This block is empty. Fill it in, remove it, or say why it is empty.")
}

func (s *state) ifStmt(n *ast.IfStmt, stack []ast.Node) {
	if len(stack) > 1 {
		if p, ok := stack[len(stack)-2].(*ast.IfStmt); ok && p.Else == n {
			return // the chain is checked from its first if
		}
	}
	seen := map[string]int{}
	for c := n; c != nil; {
		t := strings.Join(strings.Fields(s.text(c.Cond)), "")
		if c.Init != nil {
			t = strings.Join(strings.Fields(s.text(c.Init)), "") + ";" + t // "v, ok := a[k]; ok" and "v, ok := b[k]; ok" differ
		}
		if line, dup := seen[t]; dup {
			s.add("identical-conditions", c.Cond.Pos(), c.Cond.End(), fmt.Sprintf("This condition is the same as the one on line %d, so this branch can never run.", line))
		} else {
			seen[t] = s.fset.Position(c.Cond.Pos()).Line
		}
		next, ok := c.Else.(*ast.IfStmt)
		if !ok {
			break
		}
		c = next
	}
	if blk, ok := n.Else.(*ast.BlockStmt); ok && len(blk.List) > 0 && len(n.Body.List) > 0 {
		a := strings.Join(strings.Fields(s.text(n.Body)), "")
		b := strings.Join(strings.Fields(s.text(blk)), "")
		if a == b {
			s.add("duplicate-branch", blk.Pos(), blk.Pos()+1, "Both branches do exactly the same thing.")
		}
	}
}

func hasCall(n ast.Node) bool {
	found := false
	ast.Inspect(n, func(m ast.Node) bool {
		if _, ok := m.(*ast.CallExpr); ok {
			found = true
		}
		return !found
	})
	return found
}

func (s *state) binary(b *ast.BinaryExpr) {
	switch b.Op {
	case token.EQL, token.NEQ, token.LSS, token.GTR, token.LEQ, token.GEQ, token.LAND, token.LOR, token.SUB, token.QUO:
		l, r := s.text(b.X), s.text(b.Y)
		if l == r && !hasCall(b.X) && !isStringLit(b.X) {
			if _, num := b.X.(*ast.BasicLit); !num {
				s.add("self-compare", b.Pos(), b.End(), fmt.Sprintf("Both sides of %s are the same expression.", b.Op))
			}
		}
	}
}

// function checks one top-level function: size, parameters and how tangled its flow is.
func (s *state) function(fn *ast.FuncDecl) {
	s.res.Functions++
	params := 0
	for _, f := range fn.Type.Params.List {
		if len(f.Names) == 0 {
			params++
		} else {
			params += len(f.Names)
		}
	}
	c := &cx{s: s}
	c.stmts(fn.Body, 0)
	s.res.Cognitive += c.total
	s.res.Cyclomatic += cyclomatic(fn)
	name := fn.Name.Name
	if c.total > maxCognitive {
		s.add("cognitive-complexity", fn.Name.Pos(), fn.Name.End(), fmt.Sprintf("%s has a cognitive complexity of %d, over the allowed %d.", name, c.total, maxCognitive))
	}
	if c.deep != nil {
		s.add("deep-nesting", c.deep.Pos(), c.deep.Pos()+3, fmt.Sprintf("This is nested more than %d levels deep.", maxNesting))
	}
	lines := s.fset.Position(fn.End()).Line - s.fset.Position(fn.Pos()).Line + 1
	if lines > maxLines && !s.in.Test {
		s.add("function-length", fn.Name.Pos(), fn.Name.End(), fmt.Sprintf("%s is %d lines long, over the allowed %d.", name, lines, maxLines))
	}
	if params > maxParams {
		s.add("too-many-params", fn.Name.Pos(), fn.Name.End(), fmt.Sprintf("%s takes %d parameters, over the allowed %d.", name, params, maxParams))
	}
}

func cyclomatic(fn ast.Node) int {
	n := 1
	ast.Inspect(fn, func(m ast.Node) bool {
		switch x := m.(type) {
		case *ast.IfStmt, *ast.ForStmt, *ast.RangeStmt:
			n++
		case *ast.CaseClause:
			if x.List != nil {
				n++
			}
		case *ast.CommClause:
			if x.Comm != nil {
				n++
			}
		case *ast.BinaryExpr:
			if x.Op == token.LAND || x.Op == token.LOR {
				n++
			}
		}
		return true
	})
	return n
}

// cx counts cognitive complexity as SonarSource defines it.
type cx struct {
	s     *state
	total int
	deep  ast.Node
}

func children(n ast.Node, fn func(ast.Node)) {
	ast.Inspect(n, func(m ast.Node) bool {
		if m == nil || m == n {
			return true
		}
		fn(m)
		return false
	})
}

func (c *cx) stmts(n ast.Node, level int) {
	if n == nil {
		return
	}
	switch x := n.(type) {
	case *ast.IfStmt:
		c.ifStmt(x, level, false)
		return
	case *ast.ForStmt, *ast.RangeStmt, *ast.SwitchStmt, *ast.TypeSwitchStmt, *ast.SelectStmt:
		c.total += 1 + level
		if level >= maxNesting && c.deep == nil {
			c.deep = n
		}
		children(n, func(m ast.Node) { c.stmts(m, level+1) })
		return
	case *ast.FuncLit:
		children(n, func(m ast.Node) { c.stmts(m, level+1) })
		return
	case *ast.BranchStmt:
		if x.Label != nil {
			c.total++
		}
		return
	case *ast.BinaryExpr:
		if x.Op == token.LAND || x.Op == token.LOR {
			var ops []token.Token
			var leaves []ast.Expr
			var flat func(e ast.Expr)
			flat = func(e ast.Expr) {
				if b, ok := e.(*ast.BinaryExpr); ok && (b.Op == token.LAND || b.Op == token.LOR) {
					flat(b.X)
					ops = append(ops, b.Op)
					flat(b.Y)
					return
				}
				leaves = append(leaves, e)
			}
			flat(x)
			c.total++
			for i := 1; i < len(ops); i++ {
				if ops[i] != ops[i-1] {
					c.total++
				}
			}
			for _, l := range leaves {
				c.stmts(l, level)
			}
			return
		}
	}
	children(n, func(m ast.Node) { c.stmts(m, level) })
}

func (c *cx) ifStmt(n *ast.IfStmt, level int, elseIf bool) {
	if elseIf {
		c.total++
	} else {
		c.total += 1 + level
		if level >= maxNesting && c.deep == nil {
			c.deep = n
		}
	}
	c.stmts(n.Init, level)
	c.stmts(n.Cond, level)
	c.stmts(n.Body, level+1)
	switch e := n.Else.(type) {
	case *ast.IfStmt:
		c.ifStmt(e, level, true)
	case *ast.BlockStmt:
		c.total++
		c.stmts(e, level+1)
	}
}

// What dist/mermaid.js is built from: the Mermaid library alone, loaded the first time a diagram is drawn
// (see diagram.mjs), so a person who never opens one does not pay for it when the app starts.
import mermaid from 'mermaid';

export default mermaid;

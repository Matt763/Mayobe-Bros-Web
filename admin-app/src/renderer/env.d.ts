// Side-effect stylesheet imports are bundled by Vite.
declare module '*.css';
// The site's stylesheet as text (Vite ?raw), inlined into the preview page.
declare module '*.css?raw' {
  const css: string;
  export default css;
}

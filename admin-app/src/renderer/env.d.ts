// Side-effect stylesheet imports are bundled by Vite.
declare module '*.css';
// The site's stylesheet as text (Vite ?raw), inlined into the preview page.
declare module '*.css?raw' {
  const css: string;
  export default css;
}
// Pictures from the site (the logo): Vite gives their bundled address.
declare module '*.webp' {
  const url: string;
  export default url;
}

declare module '*.png' {
  const src: string;
  export default src;
}

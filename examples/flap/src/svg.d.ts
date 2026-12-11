/** An imported .svg file is the address of that image, as the page's bundler serves it. */
declare module '*.svg' {
  const url: string
  export default url
}

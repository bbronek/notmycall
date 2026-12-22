declare module 'picomatch' {
  function picomatch(globs: string[], options: { dot: boolean; windows: boolean }): (path: string) => boolean;
  namespace picomatch {
    function scan(glob: string): { base: string };
  }
  export default picomatch;
}

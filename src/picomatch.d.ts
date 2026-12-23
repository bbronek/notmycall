declare module 'picomatch' {
  function picomatch(globs: string[], options: { dot: boolean; windows: boolean }): (path: string) => boolean;
  namespace picomatch {
    function scan(glob: string): { base: string; glob: string };
  }
  export default picomatch;
}

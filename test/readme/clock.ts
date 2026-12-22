const README_NOW = '2026-11-24T10:09:41Z';
const RealDate = Date;
const shift = RealDate.parse(README_NOW) - RealDate.now();

class ReadmeDate extends RealDate {
  constructor(...value: [] | [string | number | Date]) {
    super(value.length === 0 ? RealDate.now() + shift : value[0]);
  }

  static override now(): number {
    return RealDate.now() + shift;
  }
}

globalThis.Date = ReadmeDate as DateConstructor;

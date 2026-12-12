export class Negative<A> {
  readonly #value: A;
  constructor(value: A) {
    this.#value = value;
  }
  get value(): A {
    return this.#value;
  }
}

export const positive = <A>(value: A): A => value;

export const negative = <A>(value: A): Negative<A> => new Negative(value);

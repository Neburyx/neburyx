/** A check of the product taken out, in memory, and the test cases that must then fail. */
export interface Mutant {
  readonly id: string;
  /** Set where the gate's last check on the rows it was given is what answers: only then may a case fail on an internal error. */
  readonly backstop?: true;
  readonly edits: readonly Edit[];
  readonly cases: readonly Case[];
}

export interface Edit {
  /** From the repository root; a source file, not built output. */
  readonly file: string;
  /** Text that is in the file exactly once. */
  readonly find: string;
  readonly replace: string;
}

export interface Case {
  /** The read path the case holds; a run can be asked for by it. */
  readonly path: string;
  /** Where the register lists the test under more than one concern of the path: the ones this mutant proves. */
  readonly concerns?: readonly string[];
  /** The test file, from the repository root. */
  readonly file: string;
  readonly suite: string;
  /** The title as a run reports it. */
  readonly title: string;
  /** For a row of a table test: the title as the file writes it, and the text of the file that makes this row. */
  readonly declared?: string;
  readonly row?: string;
  /** What the assertion says when the check is gone. A case that fails in another way says nothing about the check. */
  readonly failure: string;
}

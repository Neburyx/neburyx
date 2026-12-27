import { describe, expect, it } from 'vitest';
import { holdsName, namesHidden } from './withheld-names.js';

describe('a hidden name in a text', () => {
  it.each([
    ['A gadget is linked.', 'Gadget'],
    ['Two GADGETS are linked.', 'gadget'],
    ['It has one gadget-box.', 'GadgetBox'],
    ['The gadget boxes are shown.', 'GadgetBox'],
    ['One link is kept in the record.', 'KEPT_IN'],
    ['The KEPT_IN relationship.', 'KEPT_IN'],
    ['Three companies are listed.', 'Company'],
    ['One company is listed.', 'Companies'],
    ['Two statuses are shown.', 'Status'],
    ['Three people are linked.', 'Person'],
    ['One person is linked.', 'People'],
    ['Two child records are listed for the children.', 'Child'],
    ['Both analyses agree.', 'Analysis'],
    ['One box is shown.', 'Boxes'],
    ['One analysis is shown.', 'Analyses'],
    ['One movie is shown.', 'Movies'],
    ['One status is shown.', 'Statuses'],
  ])('finds the name in %j', (text, name) => {
    expect(holdsName(text, [name])).toBe(true);
  });

  it.each([
    ['A gadgetry note.', 'gadget'],
    ['A megagadget.', 'gadget'],
    ['It is kept here, in a box.', 'KEPT_IN'],
    ['A box of the gadget.', 'GadgetBox'],
  ])('leaves %j, which holds no whole word or phrase of the name', (text, name) => {
    expect(holdsName(text, [name])).toBe(false);
  });

  it('takes a name with a sign in it as written', () => {
    expect(holdsName('The a+b record.', ['a+b'])).toBe(true);
    expect(holdsName('The aab record.', ['a+b'])).toBe(false);
  });

  it('is found by no list of names, and by an empty one', () => {
    expect(holdsName('A gadget.', undefined)).toBe(false);
    expect(holdsName('A gadget.', [])).toBe(false);
  });
});

describe('a text the operator wrote', () => {
  it('names what is hidden also where the name is one word among those a name of its own is made of', () => {
    expect(holdsName('gadgetHolders', ['gadget'])).toBe(false);
    expect(namesHidden('gadgetHolders', ['gadget'])).toBe(true);
    expect(namesHidden('holdersOfGadgets', ['Gadget'])).toBe(true);
    expect(namesHidden('A gadget-box.', ['GadgetBox'])).toBe(true);
    expect(namesHidden('The GadgetBox.', ['GadgetBox'])).toBe(true);
    expect(namesHidden('widgetHolders', ['gadget'])).toBe(false);
    expect(namesHidden('A gadget.', undefined)).toBe(false);
  });
});

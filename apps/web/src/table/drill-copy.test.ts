// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { allListed, drilledAnnouncement, drillBar, goneBar, noRelationshipOf, openEnd, openInEntities, showRelationshipsOf } from './copy.js';

const whole = (parts: { readonly before: string; readonly after: string }, name: string): string => `${parts.before}${name}${parts.after}`;

describe('the words of the drill', () => {
  it('name the target of a link and of a menu item', () => {
    expect([showRelationshipsOf('Name'), openInEntities('Name'), openEnd('Name', 'From'), openEnd('Name', 'To')]).toEqual(['Show relationships of Name', 'Open Name in Entities', 'Open Name (From)', 'Open Name (To)']);
  });

  it('put the name apart in the drill bar, with the loaded counts and the way back', () => {
    const bar = drillBar(2, 1200);
    expect(whole(bar.title, 'Name')).toBe('Relationships of Name · 2 of 1,200 loaded relationships');
    expect(whole(bar.back, 'Name')).toBe('← Back to Name in Entities');
  });

  it('count one relationship in the singular, also when none of it is listed', () => {
    expect([whole(drillBar(1, 1).title, 'N'), whole(drillBar(0, 1).title, 'N'), whole(drillBar(0, 5).title, 'N')]).toEqual([
      'Relationships of N · 1 of 1 loaded relationship',
      'Relationships of N · 0 of 1 loaded relationship',
      'Relationships of N · 0 of 5 loaded relationships',
    ]);
    expect([drilledAnnouncement('N', 1, 1), drilledAnnouncement('N', 0, 6)]).toEqual(['Relationships of N: 1 of 1 loaded relationship.', 'Relationships of N: 0 of 6 loaded relationships.']);
  });

  it('say that the target is no longer shown, for many relationships, one and none', () => {
    expect([4, 1, 0].map((total) => whole(goneBar(total), 'N'))).toEqual([
      'N is no longer shown, so the table lists all 4 loaded relationships again.',
      'N is no longer shown, so the table lists the 1 loaded relationship again.',
      'N is no longer shown, so the table is no longer narrowed to it.',
    ]);
  });

  it('say what is listed after the narrowing ends, and that an entity has nothing to list', () => {
    expect([allListed(1200), allListed(1)]).toEqual(['All 1,200 loaded relationships listed.', 'The 1 loaded relationship listed.']);
    expect(noRelationshipOf('N')).toBe('No loaded relationship of N is shown.');
  });
});

import { describe, it, expect } from 'vitest';
import { activityPhrase, formatNames } from '../activityText';

describe('activityPhrase', () => {
  it('names the destination when a document is shared into a conversation', () => {
    expect(activityPhrase('doc.share_to_room', { documentTitle: 'Roadmap', room: '#general' }))
      .toBe('shared "Roadmap" with #general');
  });

  it('describes every document event the editor publishes, never the raw id', () => {
    const published = [
      'doc.add_item', 'doc.canvas_converted', 'doc.comment', 'doc.lifecycle',
      'doc.mention', 'doc.resolve_thread', 'doc.share_to_room', 'doc.unresolve_thread',
    ];
    for (const type of published) {
      expect(activityPhrase(type, { documentTitle: 'Roadmap' })).not.toContain(type);
    }
  });

  it('reads the title publishers actually send (documentTitle, not title)', () => {
    // The sidebar used to look for `detail.title`, which nothing publishes, and
    // so rendered a bare "Eve edited" with no object.
    expect(activityPhrase('doc.edit_section', { documentTitle: 'Roadmap', sectionTitle: 'Scope' }))
      .toBe('edited "Scope" in Roadmap');
  });

  it('falls back to readable words for an event nobody has mapped yet', () => {
    expect(activityPhrase('doc.something_new', {})).toBe('something new');
  });

  it('lists mentioned people the way a person would say them', () => {
    expect(formatNames([])).toBe('someone');
    expect(formatNames(['Ada'])).toBe('Ada');
    expect(formatNames(['Ada', 'Bo'])).toBe('Ada and Bo');
    expect(formatNames(['Ada', 'Bo', 'Cy'])).toBe('Ada, Bo and 1 other');
    expect(formatNames(['Ada', 'Bo', 'Cy', 'Di'])).toBe('Ada, Bo and 2 others');
  });
});

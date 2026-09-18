// The document body's two "nothing to show" offers, which used to be able to
// contradict each other on screen — see the module header.
import { describe, expect, it } from 'vitest';
import { legacyBodyOffer, type LegacyBodyOfferInput } from '../legacyBodyOffer';

const ask = (patch: Partial<LegacyBodyOfferInput> = {}) =>
  legacyBodyOffer({ isCanvas: false, sectionCount: 0, demoLoaded: false, canConvert: true, ...patch });

describe('what an empty non-canvas document offers', () => {
  it('offers the demo loader, and NOT the conversion prompt', () => {
    // The screenshot that started this: "No document content yet" and "This
    // document still uses sections" stacked on the same empty panel.
    expect(ask({ sectionCount: 0 })).toBe('empty');
  });

  it('never claims a sectionless document still uses sections', () => {
    // It is not just noise, it is false — and Convert would have nothing to
    // convert, so it would report success and change nothing.
    expect(ask({ sectionCount: 0, canConvert: true })).not.toBe('convert');
  });

  it('says nothing once the demo is in — content is on its way', () => {
    expect(ask({ sectionCount: 0, demoLoaded: true })).toBeNull();
  });
});

describe('what a sectioned document offers', () => {
  it('offers the conversion, and NOT the demo loader', () => {
    expect(ask({ sectionCount: 3 })).toBe('convert');
  });

  it('offers a reader nothing — converting is an edit', () => {
    expect(ask({ sectionCount: 3, canConvert: false })).toBeNull();
  });
});

describe('a canvas answers neither', () => {
  // Its prose lives in `body`, so the section count says nothing about whether
  // the page is empty. Reading it anyway put "No document content yet" on top
  // of a full page.
  it('says nothing however many sections it reports', () => {
    expect(ask({ isCanvas: true, sectionCount: 0 })).toBeNull();
    expect(ask({ isCanvas: true, sectionCount: 3 })).toBeNull();
  });
});

describe('the invariant, across every combination', () => {
  it('never answers both', () => {
    for (const isCanvas of [true, false]) {
      for (const sectionCount of [0, 1, 7]) {
        for (const demoLoaded of [true, false]) {
          for (const canConvert of [true, false]) {
            const answer = legacyBodyOffer({ isCanvas, sectionCount, demoLoaded, canConvert });
            expect(['empty', 'convert', null]).toContain(answer);
          }
        }
      }
    }
  });
});

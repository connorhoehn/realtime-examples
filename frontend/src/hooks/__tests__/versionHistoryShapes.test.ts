// Version history has to read BOTH document shapes, from ONE function.
//
// The hook feeds `extractSectionsFromDoc` the current doc and, separately, the
// historical compare doc. That is why the shape gate lives inside it: teach
// only one side about canvases and every diff renders the whole page as
// "added", which is a louder lie than the silence it replaces.
import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import { extractSectionsFromDoc } from '../useVersionHistory';

function sectionDoc(title: string, body: string): Y.Doc {
  const doc = new Y.Doc();
  const arr = doc.getArray('sections');
  const m = new Y.Map();
  m.set('id', 's1');
  m.set('type', 'tasks');
  m.set('title', title);
  const frag = new Y.XmlFragment();
  m.set('content', frag);
  arr.push([m]);
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(body)]);
  frag.insert(0, [p]);
  return doc;
}

function canvasDoc(body: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap('meta').set('schemaVersion', 2);
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(body)]);
  doc.getXmlFragment('body').insert(0, [p]);
  return doc;
}

describe('extractSectionsFromDoc', () => {
  it('reads a section-shaped document', () => {
    const out = extractSectionsFromDoc(sectionDoc('Intro', 'hello there'));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 's1', title: 'Intro' });
    expect(out[0]!.textContent).toContain('hello there');
  });

  // The bug: a page-shaped document produced [] on BOTH sides, so any two
  // versions compared equal and the viewer said "no changes" however much had
  // been written. The save-version dialog offered "0 sections".
  it('reads a page-shaped document as one pseudo-section', () => {
    const out = extractSectionsFromDoc(canvasDoc('the page body'));
    expect(out).toHaveLength(1);
    expect(out[0]!.textContent).toContain('the page body');
  });

  it('sees a real difference between two canvas versions', () => {
    const before = extractSectionsFromDoc(canvasDoc('first draft'));
    const after = extractSectionsFromDoc(canvasDoc('second draft'));
    expect(before).not.toEqual(after);
  });

  it('two identical canvas versions still compare equal', () => {
    expect(extractSectionsFromDoc(canvasDoc('same'))).toEqual(
      extractSectionsFromDoc(canvasDoc('same')),
    );
  });

  it('an empty page is a version with nothing in it, not a failure to load', () => {
    const out = extractSectionsFromDoc(canvasDoc(''));
    expect(out).toHaveLength(1);
    expect(out[0]!.textContent).toBe('');
  });

  // Conversion leaves the legacy `sections` root populated and FROZEN. Reading
  // it on a converted document would diff the page as it was before
  // conversion and label that the current version.
  it('ignores the frozen sections of a CONVERTED document', () => {
    const doc = sectionDoc('Old Section', 'pre-conversion text');
    doc.getMap('meta').set('schemaVersion', 2);
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('written after converting')]);
    doc.getXmlFragment('body').insert(0, [p]);

    const out = extractSectionsFromDoc(doc);
    expect(out).toHaveLength(1);
    expect(out[0]!.textContent).toContain('written after converting');
    expect(out[0]!.textContent).not.toContain('pre-conversion text');
  });
});

// frontend/src/components/doc-editor/migration/documentTypeCanvasModel.ts
//
// A document TYPE, as the opening body of a page-shaped document.
//
// ## Why this file exists at all
//
// Until it did, a known document type and the canvas were mutually exclusive.
// `NewDocumentModal.applyStarter` said so in as many words:
//
//     // A cookbook's fields ARE sections; on a page they would materialise
//     // into nothing, so picking one picks the shape that shows them.
//     setShape('sections');
//
// That was true and is no longer. `macro:field` ships (ui-components 2.196+),
// and it is precisely the page representation a typed field was missing — a run
// of them draws as the small property list `fieldText.ts`'s header describes.
// So a cookbook's fields DO have a page representation now, and the modal has
// no reason left to choose the shape on the user's behalf.
//
// ## The shape of the answer
//
// Pure data in, pure data out — deliberately the same contract as
// `../canvas/legacyDocModel.ts`, which is the other "build a `DocModel`, hand
// it to `materialize()`" transform in this tree. Nothing here can touch a
// Y.Doc, a ProseMirror schema or the DOM, so it is testable with no editor and
// callable twice for free.
//
// It lives in the app rather than beside the fourteen cookbooks in
// ui-components for one hard reason: the output type is `DocModel`, which comes
// from `distributed-core`, and ui-components does not depend on
// distributed-core (it is not in its dependencies OR its peers). Restating the
// model structurally in the library to dodge that would put a second
// declaration of the document format in the tree, which is exactly what
// `macroText.ts` refuses to do for the serializer and for the same reason.
//
// ## The mapping, and what each choice costs
//
// Keyed on `sectionType` — the section-renderer id — because that is the one
// stable, shared vocabulary between a document type's fields and the page. It
// is NOT keyed on the field's NAME: "Action Items" is an English string, a
// document type may be authored in any language, and a transform that sniffs
// for it would work on the fourteen shipped cookbooks and quietly stop working
// on the fifteenth.
//
//   text | date | number | boolean   → one `macro:field`, unanswered
//   checklist | tasks                → heading + an empty `macro:action-items`
//   link-block                       → heading + an empty `macro:links`
//   everything else (incl. rich-text)→ heading + an empty paragraph
//
// `file-upload` is deliberately in "everything else": an attachment card with
// no file on it is not an affordance — there is nothing to open — where an
// empty links block draws its "+ Add link" row. So a file-upload field keeps
// its heading, is reported as degraded, and the author drops a file where the
// heading says to.
//
// ### Why a typed field gets NO heading
//
// A `macro:field` carries its own `label:` and `FieldBlock` draws it. A heading
// above it would print the field's name twice, and the second copy is not even
// editable in the same place as the first.
//
// ### Why a seeded field has no `value:` key
//
// `fieldText.ts` is explicit and this transform is not going to disagree with
// it: "`undefined` means UNANSWERED, and unanswered is stored by removing
// `value:` from the body — never by writing `0`, `false`, the epoch, or `''`."
// A brand-new document has answered nothing. Seeding `value: ''` would say
// somebody answered with nothing, so a Sprint Retrospective would open claiming
// a velocity of zero rather than admitting nobody has measured it yet.
//
// ### Why checklist/tasks get an EMPTY action-items macro and decisions do not
//
// An empty `macro:action-items` is a real affordance: `ActionItemsBlock` draws
// "No action items yet." with a "+ Add item" button under it, so the block is
// usable the moment the page opens. An empty `macro:decision` is not the same
// bargain — `readDecision` requires a non-empty `decision:` sentence, so the
// only way to seed one is to write the FIELD'S NAME into it as though it were
// the decision reached. "Decisions Made" is not a decision. Rather than put
// words in the author's mouth (or emit a block that renders as a YAML fence
// because its required key is empty), a `decisions` field degrades to a heading
// like any other prose field, and the author inserts a real decision block when
// they have one.
//
// ### Why a field with no macro equivalent still leaves a mark
//
// A `diagram`, `file-upload` or `link-block` field, or any user-defined field
// type, has no page block to become. It does NOT vanish: its name is written as
// a heading, so the document still asks for it and the author can see what the
// type wanted. What is lost is the TYPE, and that loss is reported rather than
// swallowed — see `DocumentTypeSeedReport.degraded`.
//
// ### Why placeholders are dropped
//
// `field.placeholder` is ghost text in a section's empty editor. On a page
// there is no ghost text, so carrying it over means writing it as real
// content — and real content is content somebody has to notice and delete
// before the document is finished. `migrateLegacyDocument` already made this
// call for the conversion path ("template guidance, not document content") and
// this transform makes the same one, so a Bug Report reached by either route
// looks the same.
//
// ### Why `required` and `defaultCollapsed` are dropped
//
// Neither has a renderer on a page. `required` could be written into the field
// macro's body — the reader tolerates unknown keys — but a key no renderer
// draws is invisible weight that the next person to read the YAML has to work
// out is dead. `defaultCollapsed` is view state, not content, and a page has
// nothing to collapse. A collapsed field is still SEEDED, though: it is part of
// the type, and "usually not needed" is not "not there".
//
// ### Why the declared field order is preserved exactly
//
// It would be easy to hoist every typed field to the top so the property list
// is contiguous. It is also unnecessary — the fourteen cookbooks already
// declare their scalars first, so the property list falls out of the declared
// order on its own — and it would be an opinion this file has no standing to
// hold about somebody else's document type.

import type { Block, DocModel, Inline, JsonObject } from 'distributed-core/applications/document';
import {
  ACTION_ITEMS_MACRO_NAME,
  FIELD_MACRO_NAME,
  FIELD_TYPES,
  LINKS_MACRO_NAME,
} from '@connorhoehn/ui-components/diagram';
import type { DocumentType, DocumentTypeField } from '../../../types/documentType';

/**
 * Section-renderer ids that are exactly a `macro:field` type.
 *
 * Derived from ui-components' `FIELD_TYPES` rather than written out here, so
 * the two cannot drift. They are the same four strings by construction:
 * `fieldText.ts` took them "wholesale from the section field types
 * (`src/renderers/*​/definition.ts`) rather than invented here", so a fifth type
 * added to the macro wires itself up the moment the section world grows the
 * matching renderer id.
 */
const TYPED_FIELD_SECTION_TYPES: ReadonlySet<string> = new Set<string>(FIELD_TYPES);

/**
 * Section-renderer ids whose page representation is a checklist.
 *
 * Both of the section world's list renderers, because both are a run of things
 * to do and `macro:action-items` is the page's one tool for that.
 */
const LIST_SECTION_TYPES: ReadonlySet<string> = new Set(['checklist', 'tasks']);

/** The section renderer whose page representation is a reference list. */
const LINKS_SECTION_TYPE = 'link-block';

/** A field whose type did not survive the trip to a page. Never silent. */
export interface DegradedField {
  name: string;
  sectionType: string;
  reason: string;
}

export interface DocumentTypeSeedReport {
  /** Fields that became a `macro:field`. */
  fieldsSeeded: number;
  /** Fields that became a `macro:action-items`. */
  listsSeeded: number;
  /** Fields that became a `macro:links`. */
  linksSeeded: number;
  /** Fields that became a heading over blank prose. */
  proseSeeded: number;
  /**
   * Fields whose declared type has no page representation at all.
   *
   * `rich-text` is NOT in here: prose on a page is prose, and a heading over an
   * empty paragraph loses nothing. This list is the fields whose TYPE was lost —
   * a diagram field, a file-upload field, a user-defined one.
   */
  degraded: DegradedField[];
}

export interface DocumentTypeCanvasSeed {
  doc: DocModel;
  report: DocumentTypeSeedReport;
}

function plain(text: string): Inline[] {
  return text === '' ? [] : [{ type: 'text', value: text }];
}

function macro(name: string, data: JsonObject): Block {
  return { type: 'macro', name, data };
}

/**
 * The `macro:field` payload for an unanswered typed value.
 *
 * Written as data rather than as text, because `docModelToPm` re-dumps every
 * macro payload through the chassis serializer on the way into the editor —
 * so handing it pre-rendered YAML from `fieldMacroText` would buy nothing and
 * add a second place the body could be spelled. The two agree, and
 * `documentTypeCanvasModel.test.ts` pins that they do by serializing this and
 * comparing it to `fieldMacroText`'s output byte for byte.
 *
 * `type:` is always written, even for `text`, matching `fieldMacroText`: a
 * field's type is the whole point of the block and a body that does not say
 * what it holds invites the next tool to guess.
 */
function fieldPayload(field: DocumentTypeField): JsonObject {
  return { label: field.name, type: field.sectionType };
}

/**
 * Turns a document type into the body a new page opens with.
 *
 * The H1 is the document's title, not the type's name: on a canvas the title is
 * the first block of prose — `useCanvasDocument`'s `NON_FRONT_MATTER` note
 * explains why — which is what lets an ordinary suggestion mark edit it.
 * `migrateLegacyDocument` opens a converted document exactly the same way, so a
 * Bug Report made here and one converted from sections have the same first line.
 */
export function buildDocumentTypeCanvasModel(
  title: string,
  type: DocumentType,
): DocumentTypeCanvasSeed {
  const content: Block[] = [{ type: 'heading', level: 1, content: plain(title) }];
  const report: DocumentTypeSeedReport = {
    fieldsSeeded: 0,
    listsSeeded: 0,
    linksSeeded: 0,
    proseSeeded: 0,
    degraded: [],
  };

  for (const field of type.fields) {
    const name = field.name.trim();
    // A field with no name has nothing to label a macro with and nothing to put
    // in a heading. Skipping it is the only honest option, and it is reported.
    if (name === '') {
      report.degraded.push({
        name: '',
        sectionType: field.sectionType,
        reason: 'the field has no name, so there is nothing to label a block with',
      });
      continue;
    }
    const named: DocumentTypeField = { ...field, name };

    if (TYPED_FIELD_SECTION_TYPES.has(field.sectionType)) {
      // No heading: the macro carries its own label. See the file header.
      content.push(macro(FIELD_MACRO_NAME, fieldPayload(named)));
      report.fieldsSeeded += 1;
      continue;
    }

    content.push({ type: 'heading', level: 2, content: plain(name) });

    if (LIST_SECTION_TYPES.has(field.sectionType)) {
      // `items: []` is what `actionItemsMacroText([])` writes, and what
      // `readActionItems` reads back as an empty checklist — so the block draws
      // its "+ Add item" row rather than falling through to a YAML fence.
      content.push(macro(ACTION_ITEMS_MACRO_NAME, { items: [] }));
      report.listsSeeded += 1;
      continue;
    }

    if (field.sectionType === LINKS_SECTION_TYPE) {
      // `links: []` is what `linksMacroText([])` writes and what `readLinks`
      // reads back as an empty list, so the block draws "+ Add link" rather
      // than falling through to a fence. Same call as the checklist above.
      content.push(macro(LINKS_MACRO_NAME, { links: [] }));
      report.linksSeeded += 1;
      continue;
    }

    // Prose, and anything with no page block at all. Both get a heading over an
    // empty paragraph; only the second is a LOSS, so only the second is
    // reported.
    content.push({ type: 'paragraph', content: [] });
    report.proseSeeded += 1;
    if (field.sectionType !== 'rich-text') {
      report.degraded.push({
        name,
        sectionType: field.sectionType,
        reason:
          `no page block draws a "${field.sectionType}" field, so its name was kept as a ` +
          'heading and its type was not',
      });
    }
  }

  // `frontMatter` is deliberately empty. `docModelToPm` ignores it outright —
  // it reads `model.content` and nothing else — and the document's metadata is
  // written straight onto `ydoc.getMap('meta')` by the seeder, in the same
  // transaction as this body. Putting anything here would be a value nobody
  // reads.
  return { doc: { frontMatter: {}, content }, report };
}

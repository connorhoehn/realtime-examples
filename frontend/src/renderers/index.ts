// Central registration barrel — import once to register all field type definitions
// and section renderers. SectionBlock and reader components import from here to
// trigger side-effect registration before calling getRenderer() or getFieldTypes().

import {
  textFieldType, dateFieldType, numberFieldType, booleanFieldType,
  TextEditorRenderer, TextReaderRenderer,
  DateEditorRenderer, DateReaderRenderer,
  NumberEditorRenderer, NumberReaderRenderer,
  BooleanEditorRenderer, BooleanReaderRenderer,
} from '@connorhoehn/ui-components';
import { registerRenderer, registerFieldType } from './registry';
import { registerCustomFieldTypes } from '../hooks/useCustomFieldTypes';

import tasksDef from './tasks/definition';
import richTextDef from './rich-text/definition';
import decisionsDef from './decisions/definition';
import checklistDef from './checklist/definition';
import fileUploadDef from './file-upload/definition';
import diagramDef from './diagram/definition';
import linkBlockDef from './link-block/definition';

import DefaultRenderer from './default/DefaultRenderer';
import RichTextEditorRenderer from './rich-text/RichTextEditorRenderer';
import RichTextReaderRenderer from './rich-text/RichTextReaderRenderer';
import TasksEditorRenderer from './tasks/TasksEditorRenderer';
import TasksReaderRenderer from './tasks/TasksReaderRenderer';
import ChecklistEditorRenderer from './checklist/ChecklistEditorRenderer';
import ChecklistReaderRenderer from './checklist/ChecklistReaderRenderer';
import DecisionsEditorRenderer from './decisions/DecisionsEditorRenderer';
import DecisionsReaderRenderer from './decisions/DecisionsReaderRenderer';
import FileUploadEditorRenderer from './file-upload/FileUploadEditorRenderer';
import FileUploadReaderRenderer from './file-upload/FileUploadReaderRenderer';
import DiagramEditorRenderer from './diagram/DiagramEditorRenderer';
import DiagramReaderRenderer from './diagram/DiagramReaderRenderer';
import LinkBlockEditorRenderer from './link-block/LinkBlockEditorRenderer';
import LinkBlockReaderRenderer from './link-block/LinkBlockReaderRenderer';

// Field type definitions (metadata + renderer key manifests)
registerFieldType(tasksDef);
registerFieldType(richTextDef);
registerFieldType(decisionsDef);
registerFieldType(checklistDef);
// Phase 51 / hub#66 — new section types. Renderers fall through to
// DefaultRenderer (registered with the '*' wildcard above) until
// dedicated editor/reader components ship as follow-ups.
registerFieldType(fileUploadDef);
registerFieldType(diagramDef);
registerFieldType(linkBlockDef);

// Renderer components per (sectionType × viewMode)
registerRenderer('*', '*', DefaultRenderer);

// The four scalar renderers come from the LIBRARY, not from a fifth copy of
// this directory.
//
// This file is a fork of ui-components' registry — `registry.ts` is still
// byte-identical to the library's — and the fork is why the scalar renderers
// shipped in 2.190.0 rendered nothing here: registering them there reached
// nothing the app draws. Between copying eight components and importing them,
// importing is the one that makes the fork smaller.
//
// Without these, 151 of the fourteen starter types' 219 fields fall through to
// DefaultRenderer: a Bug Report's Severity ("Critical / High / Medium / Low")
// renders as a prose box with a heading toolbar, and an Invoice's due date is
// a paragraph. `checkbox` is registered alongside `boolean` because it is the
// name this codebase actually emits for a boolean field.
// The DEFINITIONS too, not only the renderers. A definition carries the label,
// icon and description — without them `getFieldType('date')` is undefined, a
// section chip cannot name itself, and the Data Types screen cannot list what
// exists.
registerFieldType(textFieldType);
registerFieldType(dateFieldType);
registerFieldType(numberFieldType);
registerFieldType(booleanFieldType);

registerRenderer('text', 'editor', TextEditorRenderer);
registerRenderer('text', 'ack',    TextReaderRenderer);
registerRenderer('text', 'reader', TextReaderRenderer);

registerRenderer('date', 'editor', DateEditorRenderer);
registerRenderer('date', 'ack',    DateReaderRenderer);
registerRenderer('date', 'reader', DateReaderRenderer);

registerRenderer('number', 'editor', NumberEditorRenderer);
registerRenderer('number', 'ack',    NumberReaderRenderer);
registerRenderer('number', 'reader', NumberReaderRenderer);

registerRenderer('boolean', 'editor', BooleanEditorRenderer);
registerRenderer('boolean', 'ack',    BooleanReaderRenderer);
registerRenderer('boolean', 'reader', BooleanReaderRenderer);
registerRenderer('checkbox', 'editor', BooleanEditorRenderer);
registerRenderer('checkbox', 'ack',    BooleanReaderRenderer);
registerRenderer('checkbox', 'reader', BooleanReaderRenderer);

registerRenderer('rich-text', 'editor', RichTextEditorRenderer);
registerRenderer('rich-text', 'ack',    RichTextReaderRenderer);
registerRenderer('rich-text', 'reader', RichTextReaderRenderer);

registerRenderer('tasks', 'editor', TasksEditorRenderer);
registerRenderer('tasks', 'ack',    TasksReaderRenderer);
registerRenderer('tasks', 'reader', TasksReaderRenderer);

registerRenderer('checklist', 'editor', ChecklistEditorRenderer);
registerRenderer('checklist', 'ack',    ChecklistReaderRenderer);
registerRenderer('checklist', 'reader', ChecklistReaderRenderer);

registerRenderer('decisions', 'editor', DecisionsEditorRenderer);
registerRenderer('decisions', 'ack',    DecisionsReaderRenderer);
registerRenderer('decisions', 'reader', DecisionsReaderRenderer);

// Phase 51 / hub#71 — File Upload / Diagram / Link Block.
registerRenderer('file-upload', 'editor', FileUploadEditorRenderer);
registerRenderer('file-upload', 'ack',    FileUploadReaderRenderer);
registerRenderer('file-upload', 'reader', FileUploadReaderRenderer);

registerRenderer('diagram', 'editor', DiagramEditorRenderer);
registerRenderer('diagram', 'ack',    DiagramReaderRenderer);
registerRenderer('diagram', 'reader', DiagramReaderRenderer);

registerRenderer('link-block', 'editor', LinkBlockEditorRenderer);
registerRenderer('link-block', 'ack',    LinkBlockReaderRenderer);
registerRenderer('link-block', 'reader', LinkBlockReaderRenderer);

// User-defined field types (localStorage) extend a base type, so they register
// after every built-in definition above.
registerCustomFieldTypes();

export {
  registerRenderer,
  getRenderer,
  listRegisteredRenderers,
  registerFieldType,
  getFieldTypes,
  getFieldType,
} from './registry';

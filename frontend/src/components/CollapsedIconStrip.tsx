// frontend/src/components/CollapsedIconStrip.tsx
//
// The collapsed sidebar's icon strip is the library's (ui-components 2.386.0:
// the active section's tinted square and bar, the menu button in the header
// row). AppLayout imports it from the library directly; this re-export keeps
// the old import path working.
export { CollapsedIconStrip, type CollapsedIconStripProps } from '@connorhoehn/ui-components';
export { CollapsedIconStrip as default } from '@connorhoehn/ui-components';

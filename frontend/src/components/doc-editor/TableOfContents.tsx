// frontend/src/components/doc-editor/TableOfContents.tsx
//
// Mini table of contents sidebar that shows document sections as landmarks.
// Highlights the currently visible section as the user scrolls.
//
// Migrated off inline styles onto ui-components composites (Stack,
// SectionLabel, Button variant="link", StatusDot) + Tailwind token classes.
// ui-components has no dedicated outline/tree-list composite, so this stays
// composed from those primitives, same as the FloatingCard host (see
// DocumentEditorPage.tsx) already does for the surrounding chrome.

import { useState, useEffect, useCallback } from 'react';
import { Button, SectionLabel, Stack, StatusDot } from '@connorhoehn/ui-components/shared';

interface Section {
  id: string;
  title: string;
}

interface TableOfContentsProps {
  sections: Section[];
  focusedSectionId: string | null;
}

export default function TableOfContents({ sections, focusedSectionId }: TableOfContentsProps) {
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);

  // Track which section is currently in view using IntersectionObserver
  useEffect(() => {
    if (sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        // Find the most visible section
        let bestEntry: IntersectionObserverEntry | null = null;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            if (!bestEntry || entry.intersectionRatio > bestEntry.intersectionRatio) {
              bestEntry = entry;
            }
          }
        }
        if (bestEntry) {
          const id = bestEntry.target.id.replace('section-', '');
          setActiveSectionId(id);
        }
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1], rootMargin: '-80px 0px -40% 0px' },
    );

    for (const section of sections) {
      const el = document.getElementById(`section-${section.id}`);
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, [sections]);

  // Use focused section as fallback
  const currentId = activeSectionId || focusedSectionId;

  const handleClick = useCallback((sectionId: string) => {
    const el = document.getElementById(`section-${sectionId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  // Deduplicate sections by ID
  const uniqueSections = sections.filter((s, i, arr) => arr.findIndex(x => x.id === s.id) === i);

  if (uniqueSections.length === 0) return null;

  const currentIndex = uniqueSections.findIndex(s => s.id === currentId);

  return (
    <Stack gap="none" className="max-h-[calc(100vh-160px)] w-[140px] overflow-y-auto text-[11px]">
      <SectionLabel as="div" className="mb-1.5">
        Contents
      </SectionLabel>

      {uniqueSections.map((section, idx) => {
        const isActive = section.id === currentId;
        const isPast = currentIndex >= 0 && idx < currentIndex;

        return (
          <Button
            key={section.id}
            type="button"
            variant="link"
            onClick={() => handleClick(section.id)}
            className={`flex w-full items-center gap-2 py-1 text-left no-underline hover:no-underline ${
              isActive
                ? 'font-semibold text-text-primary'
                : isPast
                  ? 'font-normal text-text-secondary'
                  : 'font-normal text-text-tertiary'
            }`}
          >
            <span className="flex w-3 shrink-0 flex-col items-center">
              <StatusDot
                size={isActive ? 'sm' : 'xs'}
                color={isActive ? 'var(--color-primary)' : isPast ? 'var(--color-text-secondary)' : 'var(--color-border)'}
                pulse={isActive}
              />
            </span>
            <span className="overflow-hidden text-ellipsis whitespace-nowrap text-[11px]">
              {section.title || 'Untitled'}
            </span>
          </Button>
        );
      })}

      {/* Progress indicator */}
      {currentIndex >= 0 && (
        <div className="mt-2 text-[10px] text-text-tertiary">
          {currentIndex + 1} / {uniqueSections.length}
        </div>
      )}
    </Stack>
  );
}

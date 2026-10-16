import { PATCH_NOTES, type PatchItem } from '../patchNotes.js';
import { SiteFooter } from './SiteFooter.js';

export interface PatchNotesViewProps {
  /** Leave the page (back to the report overview when one is open, else the landing page). */
  onBack: () => void;
}

/**
 * Patch history page, reached from the site footer. Structured like World of Warcraft patch
 * notes: an entry per grouping, area headings, sub-headings, terse bullets, a rare developers'
 * note. Same grayscale chrome as the landing page: the content is text, so nothing takes color.
 */
export function PatchNotesView({ onBack }: PatchNotesViewProps) {
  return (
    <div className="patch-notes">
      <div className="patch-notes-inner">
        <div className="patch-notes-head">
          <button type="button" className="patch-notes-back" onClick={onBack}>
            ‹ Back
          </button>
          <h1 className="patch-notes-title">Patch notes</h1>
        </div>
        {PATCH_NOTES.map((note) => (
          <section key={note.date + note.title} className="patch-note">
            <div className="patch-note-meta">
              <time dateTime={note.date}>{note.date}</time>
              {note.patch && <span className="patch-note-patch">{note.patch}</span>}
            </div>
            <h2 className="patch-note-title">{note.title}</h2>
            {note.devNote && <DevNote text={note.devNote} />}
            {note.sections.map((sec) => (
              <div key={sec.heading} className="patch-section">
                <h3 className="patch-section-title">{sec.heading}</h3>
                {sec.items && <Items items={sec.items} />}
                {sec.sub?.map((s) => (
                  <div key={s.heading} className="patch-subsection">
                    <h4 className="patch-subsection-title">{s.heading}</h4>
                    <Items items={s.items} />
                  </div>
                ))}
              </div>
            ))}
          </section>
        ))}
        <SiteFooter />
      </div>
    </div>
  );
}

function Items({ items }: { items: PatchItem[] }) {
  return (
    <ul className="patch-note-list">
      {items.map((it, i) =>
        typeof it === 'string' ? (
          <li key={i}>{it}</li>
        ) : (
          <li key={i}>
            {it.text}
            {it.devNote && <DevNote text={it.devNote} />}
          </li>
        ),
      )}
    </ul>
  );
}

function DevNote({ text }: { text: string }) {
  return (
    <p className="patch-devnote">
      <span className="patch-devnote-label">Developers’ note:</span> {text}
    </p>
  );
}

import { PATCH_NOTES } from '../patchNotes.js';
import { SiteFooter } from './SiteFooter.js';

export interface PatchNotesViewProps {
  /** Leave the page (back to the report overview when one is open, else the landing page). */
  onBack: () => void;
}

/**
 * Patch history page, reached from the site footer. A plain scrollable list of groupings, newest
 * first, in the same grayscale chrome as the landing page: the content is text, so nothing here
 * takes color.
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
          <p className="patch-notes-lede">
            What changed in Pocket Raid Tools, in plain words. Newest first.
          </p>
        </div>
        {PATCH_NOTES.map((note) => (
          <section key={note.date + note.title} className="patch-note">
            <div className="patch-note-meta">
              <time dateTime={note.date}>{note.date}</time>
              {note.patch && <span className="patch-note-patch">{note.patch}</span>}
            </div>
            <h2 className="patch-note-title">{note.title}</h2>
            <ul className="patch-note-list">
              {note.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </section>
        ))}
        <SiteFooter />
      </div>
    </div>
  );
}

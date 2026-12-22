import { PATCH_NOTES, type PatchItem } from '../patchNotes.js';
import { TextPage, type TextPageProps } from './TextPage.js';

/**
 * Patch history page, reached from the site footer. Structured like World of Warcraft patch
 * notes: an entry per grouping, area headings, sub-headings, terse bullets, a rare developers'
 * note.
 */
export function PatchNotesView(props: Omit<TextPageProps, 'page' | 'children'>) {
  return (
    <TextPage page="patchNotes" {...props}>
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
              <h3 className="text-page-heading">{sec.heading}</h3>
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
    </TextPage>
  );
}

function Items({ items }: { items: PatchItem[] }) {
  return (
    <ul className="text-page-list">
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

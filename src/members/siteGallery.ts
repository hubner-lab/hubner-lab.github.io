// The Gallery section of the Site tab: add a photo, say what it shows, publish it, change its
// words, take it off the site or delete it. The picture is made ready in the browser
// (galleryPicture) and is read back only for the photo whose row is open. Every string that came
// from the database goes in as text.
import { button, h } from './dom';
import { galleryPicture, type GalleryPicture } from './photo';
import type { SiteContext } from './site';
import { GALLERY_MAX, galleryContent, validateGallery, type GalleryErrors, type GalleryValues } from './siteLimits';
import {
  deleteGalleryPhoto, loadGallery, loadGalleryImage, loadSiteInfo, saveGalleryPhoto, type GalleryRow, type SiteInfo,
} from './siteStore';

const NEW = ' new';   // never an id: an id has no space

const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

export function mountGallery(root: HTMLElement, ctx: SiteContext) {
  let rows: GalleryRow[] = [];
  let info: SiteInfo | null = null;
  let openId: string | null = null;
  let dirty = false;
  let busy = false;

  async function refresh() {
    try {
      [rows, info] = await Promise.all([loadGallery(ctx.db), loadSiteInfo(ctx.siteUrl)]);
      if (openId !== null && openId !== NEW && !rows.some((r) => r.id === openId)) openId = null;
      dirty = false;
      render();
    } catch (e) {
      ctx.onError(e);
    }
  }

  /** Where a photo stands, in words. */
  function state(r: GalleryRow): { label: string; badge: string } {
    if (r.publishedRev === null) {
      const lingering = info !== null && Object.hasOwn(info.gallery.synced, r.id);
      const label = r.status === 'draft' ? 'Draft' : 'Unpublished';
      return { label: lingering ? `${label}, still on the site until its next update` : label, badge: '' };
    }
    if (info !== null && info.gallery.synced[r.id] !== r.publishedRev) return { label: 'Published, waiting for the site', badge: 'm-pending' };
    return { label: 'On the site', badge: 'm-approved' };
  }

  function open(id: string | null) {
    if (dirty && !confirm('Discard what you typed in the open form?')) return;
    dirty = false;
    openId = id;
    render();
  }

  function head() {
    const late = rows.filter((r) => r.publishedRev !== null && state(r).badge === 'm-pending'
      && r.publishedAt !== null && Date.now() - r.publishedAt.toMillis() > ctx.waitWarnMs);
    return h(
      'div', { class: 'mb-6' },
      h('p', { class: 'm-small' },
        'Photos for the Gallery page. Each one is made smaller here, in your browser, and loses the data of the camera (including where it was taken). A published photo reaches the site by itself. ',
        h('a', { class: 'm-link', href: ctx.syncWorkflow, target: '_blank', rel: 'noopener noreferrer' }, 'Publish now'),
        ' opens the update job on GitHub; press "Run workflow" there to skip the wait.'),
      late.length > 0 && h('div', { class: 'm-note m-error mt-4', role: 'alert' },
        h('strong', {}, `${late.length} published ${late.length > 1 ? 'photos have' : 'photo has'} waited more than 90 minutes for the site.`),
        h('span', {}, 'The update job may have failed. Open it with "Publish now" and check the last run.')),
    );
  }

  function render() {
    const parts: Array<HTMLElement | false> = [
      head(),
      h('div', { class: 'm-add' },
        openId === NEW
          ? h('div', { class: 'm-row' }, h('p', { class: 'm-rowhead m-hwhead' }, h('span', { class: 'm-rowname' }, 'New photo')), form(null))
          : button('Add a photo', 'm-btn', () => open(NEW))),
      h('div', { class: 'mt-6' },
        rows.length === 0 && h('p', { class: 'm-small' }, 'No photos yet.'),
        ...rows.map(rowEl)),
    ];
    root.replaceChildren(...parts.filter((part): part is HTMLElement => part !== false));
  }

  function rowEl(r: GalleryRow) {
    const where = state(r);
    const isOpen = openId === r.id;
    const summary = h('button', { type: 'button', class: 'm-rowhead', 'aria-expanded': String(isOpen) },
      h('span', { class: 'm-rowname' }, r.caption || r.alt, ' ', h('span', { class: 'm-req' }, r.date)),
      h('span', { class: `m-badge ${where.badge}` }, where.label));
    summary.addEventListener('click', () => open(isOpen ? null : r.id));
    return h('div', { class: 'm-row' }, summary, isOpen && form(r));
  }

  /** The form of a photo. `r` is null for a photo that does not exist yet: it asks for the file. */
  function form(r: GalleryRow | null): HTMLElement {
    let picture: GalleryPicture | null = null;
    const file = h('input', { class: 'm-input', type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    const shown = h('img', { class: 'm-shot', alt: '', hidden: true });
    const about = h('span', { class: 'm-hint' });
    const caption = h('input', { class: 'm-input', type: 'text', maxlength: String(GALLERY_MAX.caption), autocomplete: 'off' });
    const alt = h('input', { class: 'm-input', type: 'text', maxlength: String(GALLERY_MAX.alt), autocomplete: 'off' });
    const date = h('input', { class: 'm-input', type: 'date' });
    caption.value = r?.caption ?? '';
    alt.value = r?.alt ?? '';
    date.value = r?.date ?? today();
    const errs = { caption: h('span', { class: 'm-err', hidden: true }), alt: h('span', { class: 'm-err', hidden: true }), date: h('span', { class: 'm-err', hidden: true }) };
    const said = h('p', { class: 'm-err', role: 'alert' });

    const show = (url: string) => { shown.src = url; shown.hidden = false; };
    if (r) {
      void loadGalleryImage(ctx.db, r.id).then((bytes) => {
        if (bytes) show(URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' })));
      }, ctx.onError);
    }
    file.addEventListener('change', () => {
      const chosen = file.files?.[0];
      picture = null;
      shown.hidden = true;
      said.textContent = '';
      about.textContent = '';
      if (!chosen) return;
      about.textContent = 'Making the picture ready…';
      galleryPicture(chosen).then((made) => {
        picture = made;
        show(made.url);
        about.textContent = `${made.w} x ${made.h} px, ${Math.round(made.bytes.length / 1024)} KB`;
        dirty = true;
      }, (e: Error) => {
        about.textContent = '';
        said.textContent = e.message;
        file.value = '';   // so that the same file, cropped and saved under its name, is a new choice
      });
    });

    const showErrors = (errors: GalleryErrors) => {
      for (const k of ['caption', 'alt', 'date'] as const) {
        errs[k].textContent = errors[k] ?? '';
        errs[k].toggleAttribute('hidden', !errors[k]);
      }
    };

    /** Run one action on the database, then reload the list. A failure leaves the form as it is. */
    const run = async (action: () => Promise<unknown>) => {
      if (busy) return;
      busy = true;
      said.textContent = '';
      root.setAttribute('aria-busy', 'true');
      try {
        await action();
        dirty = false;
        openId = null;
        await refresh();
      } catch (e) {
        ctx.onError(e);
        said.textContent = ctx.describe(e) ?? 'Something went wrong. Try again.';
      } finally {
        busy = false;
        root.removeAttribute('aria-busy');
      }
    };

    const save = (status: 'draft' | 'published' | 'unpublished') => {
      const values: GalleryValues = galleryContent({ caption: caption.value, alt: alt.value, date: date.value });
      const errors = validateGallery(values);
      showErrors(errors);
      if (Object.keys(errors).length > 0) return;
      const photoRev = r?.photoRev ?? picture?.rev;
      if (photoRev === undefined) {
        said.textContent = 'Choose a picture first.';
        return;
      }
      void run(() => saveGalleryPhoto(ctx.db, r?.id ?? null, values, photoRev, status, r ? null : picture));
    };

    const field = (label: string, control: HTMLElement, ...more: HTMLElement[]) =>
      h('label', { class: 'm-label' }, h('span', {}, label), control, ...more);

    const published = r !== null && r.publishedRev !== null;
    const el = h('div', { class: 'm-rowbody m-shotform' },
      r === null && field('Picture', file, about),
      shown,
      field('Caption (shown under the photo, may be empty)', caption, errs.caption),
      field('What the photo shows (read aloud to people who cannot see it)', alt, errs.alt),
      field('Day', date, errs.date),
      said,
      h('div', { class: 'm-actions' },
        published
          ? button('Save and publish', 'm-btn', () => save('published'))
          : button('Publish', 'm-btn', () => save('published')),
        published
          ? button('Take off the site', 'm-link', () => save('unpublished'))
          : button('Save as draft', 'm-link', () => save(r?.status === 'unpublished' ? 'unpublished' : 'draft')),
        r !== null && button('Delete', 'm-link', () => {
          if (confirm('Delete this photo for good? It also leaves the site at its next update.')) void run(() => deleteGalleryPhoto(ctx.db, r.id));
        }),
        button('Close', 'm-link', () => open(null))));
    for (const [key, control] of [['caption', caption], ['alt', alt], ['date', date]] as const) {
      control.addEventListener('input', () => {
        dirty = true;
        errs[key].setAttribute('hidden', '');   // its message is about what stood there before
      });
    }
    return el;
  }

  void refresh();
  return { refresh, hasUnsaved: () => dirty };
}

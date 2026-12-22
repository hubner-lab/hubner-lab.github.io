// The facts the pages share, in one place: names, links, the address, the switches.
//
// `defaults` below is what the repository holds. An admin can change most of it in the Site tab
// of /members ("Shared facts"): the sync job writes what was saved to src/data/site/facts.json,
// and `site`, which every page reads, is `defaults` with that file laid over it, field by field
// (src/lib/sitecontent.ts). Without the file, or for a field of it that does not pass its check,
// the value below stands. What the form does not hold stays here alone: the address of the site,
// the time zone, the addresses of the menu, the PI's Scholar id and spellings, the map, the
// theme colours and the social image.
// The two imports carry their extension and read no Astro module, so the tests and the scripts
// load this file in plain Node as well as the pages do in Astro.
import { readGenerated } from './lib/generated.ts';
import { withFacts } from './lib/sitecontent.ts';

export interface NavLink {
  href: string;
  label: string;
}

export interface Organisation {
  name: string;
  /** The name where room is short: the footer's one-line list. */
  short?: string;
  url?: string;
}

export interface SiteConfig {
  /** The lab's name: the wordmark, and the last part of every page title. */
  name: string;
  /** The title of the home page. */
  title: string;
  /** The description of a page that gives none. */
  description: string;
  /** Where the site is served. The same value is `site` in astro.config.mjs. */
  url: string;
  /** The lab's GitHub page: the button in the header (src/components/Nav.astro). */
  github: string;
  /** The lab's time zone: the dates the site prints are days there, not on the build machine. */
  timeZone: string;
  /** The pages in the navigation, in order. Built paths end with a slash. */
  nav: NavLink[];
  pi: {
    name: string;
    title: string;
    email: string;
    /** Google Scholar id: the value after "user=" in the profile link. */
    scholar: string;
    /** ORCID iD. The publications job reads the PI's works by it (scripts/publications.py). */
    orcid: string;
    /** The PI's name as publication records spell it. Compared with accents folded. */
    spellings: string[];
  };
  /** The postal address, one line per entry. */
  address: string[];
  /** Town and country, where the full address would be too much. */
  city: string;
  affiliations: Organisation[];
  /** Shown beside the affiliations once the list has entries. */
  funders: Organisation[];
  /**
   * The "Join us" text and button of the Contact page (src/components/JoinUs.astro): shown when
   * `enabled` is true, the text above a button with the title.
   */
  joinUs: { enabled: boolean; title: string; text: string };
  /**
   * Lab members who are not on the Team page, by full name. The Publications page shows these
   * names in bold, like the people on the Team page.
   */
  labAuthors: string[];
  /**
   * The contact map: the point in its centre, its zoom as OpenStreetMap counts it, the name of
   * the place and the page that opens it on openstreetmap.org. The map is a picture in
   * src/assets/contact/: after a change of the point or the zoom, draw it again with
   * `node scripts/contact-map.mjs` (a test fails until the picture matches).
   */
  map: { lat: number; lon: number; zoom: number; label: string; osmUrl: string };
  /**
   * The colour a browser paints its own bars with: the page background of each theme.
   * The same values as `--color-paper` in src/styles/global.css (a test compares them).
   */
  themeColor: { dark: string; light: string };
  /** The image a link to the site shows when it is shared. A file in public/. */
  socialImage: { path: string; width: number; height: number; alt: string };
}

/** What the repository holds: the value of every fact until the form says otherwise. */
export const defaults: SiteConfig = {
  name: 'Hübner Lab',
  title: 'Hübner Lab | Evolutionary and landscape genomics',
  description: 'Hübner Lab — evolutionary and landscape genomics at Tel-Hai College and Migal.',
  url: 'https://hubner-lab.github.io',
  github: 'https://github.com/hubner-lab',
  timeZone: 'Asia/Jerusalem',

  nav: [
    { href: '/research/', label: 'Research' },
    { href: '/team/', label: 'Team' },
    { href: '/publications/', label: 'Publications' },
    { href: '/gallery/', label: 'Gallery' },
    { href: '/contact/', label: 'Contact' },
  ],

  pi: {
    name: 'Sariel Hübner',
    title: 'Associate Professor',
    email: 'sariel.hubner@migal.org.il',
    scholar: 'yqB4jesAAAAJ',
    orcid: '0000-0003-3660-4634',
    spellings: ['Sariel Hübner', 'S Hübner', 'Sariel Huebner', 'S Huebner'],
  },

  address: ['Migal – Galilee Research Institute', '2 Hamaarag St.', 'Kiryat Shmona 1101600', 'Israel'],
  city: 'Kiryat Shmona, Israel',

  affiliations: [
    { name: 'Tel-Hai College', url: 'https://www.telhai.ac.il/' },
    { name: 'Migal – Galilee Research Institute', short: 'Migal', url: 'https://www.migal.org.il' },
  ],

  funders: [],

  // "Join us" on the Contact page: `text` is the paragraph, `title` the words of the button under
  // it. It is switched on in the Shared facts of the Site tab.
  joinUs: {
    enabled: false,
    title: 'Join Us',
    text: 'We welcome enquiries from students and postdocs interested in plant genomics. Write to the PI to start a conversation.',
  },

  labAuthors: [],

  // The place the owner named on 2026-12-04 (a Google Maps link to "MIGAL Research Institute
  // (new building)"): a building on the eastern campus of Tel-Hai, north of Kiryat Shmona.
  // OpenStreetMap has the campus (way 581401408, "Tel Chai College, Eastern Campus") and no
  // object for the building, so the link opens openstreetmap.org with a marker on the point.
  map: {
    lat: 33.2299892,
    lon: 35.5821841,
    zoom: 15,
    label: 'Tel-Hai University, eastern campus, Upper Galilee',
    osmUrl: 'https://www.openstreetmap.org/?mlat=33.2299892&mlon=35.5821841#map=17/33.2299892/35.5821841',
  },

  themeColor: { dark: '#221208', light: '#F7F6F1' },

  socialImage: {
    path: '/og.jpg',
    width: 1200,
    height: 630,
    alt: 'Hübner Lab: evolutionary and landscape genomics',
  },
};

/** The facts the pages show: the defaults, with what an admin saved in the Site tab laid over them. */
export const site: SiteConfig = withFacts(defaults, readGenerated('facts'));

// The texts of the home page and of the Research page, in one place.
//
// `textDefaults` below is what the repository holds. An admin can change every one of them in
// the Site tab of /members ("Page texts"): the sync job writes what was saved to
// src/data/site/texts.json, and `texts`, which the pages read, is the defaults with that file
// laid over them (withTexts in src/lib/sitecontent.ts). Without the file, or for a field of it
// that does not pass its check, the text below stands.
//
// A Latin name inside a text is marked with stars, as *Hordeum spontaneum*. The pages set every
// name of `italics` in italics wherever it stands (pieces() in src/lib/richtext.ts): the marked
// names, the species of the three questions and the Latin names of the study systems.
// The pictures of the three questions, and what each picture shows, belong to the Research page
// and stay there: the first, second and third question keep their picture.
// The imports carry their extension and read no Astro module, so the tests load this file in
// plain Node as well as the pages do in Astro.
import { readGenerated } from './lib/generated.ts';
import { italicNames, withTexts, type Texts } from './lib/sitecontent.ts';

/** What the repository holds: every text until the form says otherwise. */
export const textDefaults: Texts = {
  heroTitle: 'Evolutionary and landscape genomics',
  heroTag: 'Decoding the genomic basis of plant adaptation, speciation, and domestication — from wild barley to sunflower.',

  missionTitle: 'Understanding how plants adapt and diversify across landscapes',
  missionText: 'Our research integrates population genomics, landscape ecology, and quantitative genetics to understand the forces shaping genetic diversity in wild and domesticated plant species. We work across a range of crops and their wild relatives — including wild barley, sunflower, wheat, grapevine, and tef — using genome-wide data to illuminate the evolutionary histories and adaptive potential of these plants.',

  researchTitle: 'The genomics of plant evolution',
  researchLead: 'We study how selection, drift, gene flow, and the environment shape genetic variation across plant populations and species. Our work spans wild and domesticated systems, combining population-scale whole-genome sequencing with landscape, ecological, and phenotypic data.',

  questions: [
    {
      title: 'Speciation',
      text: 'How do populations diverge into distinct species? We investigate the genomic architecture of reproductive isolation, admixture barriers, and the role of chromosomal rearrangements in speciation — with a focus on wild barley (*Hordeum spontaneum*) and sunflower.',
      species: ['Hordeum spontaneum', 'Helianthus annuus'],
    },
    {
      title: 'Adaptation',
      text: 'How do plants track environmental heterogeneity? We identify signatures of local adaptation using landscape genomics, environmental association analysis, and GWAS, linking genetic variants to climate, soil, and phenology across large geographic gradients.',
      species: ['Hordeum spontaneum', 'Triticum aestivum', 'Eragrostis tef'],
    },
    {
      title: 'Domestication',
      text: 'What genomic changes accompanied the transition from wild to cultivated? We reconstruct domestication history, identify selective sweeps, and trace the origin and spread of crop lineages — in barley, wheat, grapevine, and tef.',
      species: ['Hordeum vulgare', 'Triticum aestivum', 'Vitis vinifera', 'Eragrostis tef'],
    },
  ],

  // The species the lab works with: the common name, and the Latin name where the lab gives one.
  systems: [
    { name: 'Wild barley', latin: 'Hordeum spontaneum' },
    { name: 'Barley', latin: 'Hordeum vulgare' },
    { name: 'Wild emmer wheat', latin: '' },
    { name: 'Bread wheat', latin: 'Triticum aestivum' },
    { name: 'Sunflower', latin: 'Helianthus annuus' },
    { name: 'Grapevine', latin: 'Vitis vinifera' },
    { name: 'Tef', latin: 'Eragrostis tef' },
  ],
};

/** The texts the pages show: the defaults, with what an admin saved in the Site tab laid over them. */
export const texts: Texts = withTexts(textDefaults, readGenerated('texts'));

/** Every Latin name of these texts: what the pages set in italics, wherever it stands. */
export const italics: string[] = italicNames(texts);

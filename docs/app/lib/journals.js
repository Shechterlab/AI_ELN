/* What journals ask of a figure, as each publisher states it on the page in `source` (looked up on `checked`).
   A number that the page does not give is left out, and then nothing is claimed about it. To correct a journal or add one,
   change the list below and give the page it came from.

   columns: [name, width in mm]; height: the greatest, in mm; text and line: the smallest (and greatest) size in points;
   dpi: the lowest resolution of a photograph or blot at printed size. */

const checked = '2026-12-25';
const NAR = 'NAR Cancer, NAR Genomics and Bioinformatics';
export const JOURNALS = [
  { name: 'ACS journals', columns: [['1 column', 84.7], ['2 columns', 177.8]], height: 232.8, text: [4.5], line: [0.5], dpi: 300, note: 'The height includes the legend. Grayscale pictures need 600 dpi and black-and-white line art 1200.', source: 'https://researcher-resources.acs.org/publish/author_guidelines/pdf?coden=jacs' },
  { name: 'Cell Press', columns: [['1 column', 85], ['1.5 columns', 114], ['full width', 174]], text: [6, 8], line: [0.5, 1.5], dpi: 300, note: 'Cell, Molecular Cell, Cell Reports and others. Matter, Chem, iScience and STAR Protocols use other widths. Black-and-white pictures need 500 dpi and line art 1000.', source: 'https://www.cell.com/information-for-authors/figure-guidelines' },
  { name: 'eLife', columns: [['smallest width', 100], ['full page', 200]], dpi: 300, source: 'https://elife-rp.msubmit.net/html/elife-rp_author_instructions.html' },
  { name: 'Elsevier journals', columns: [['1 column', 90], ['1.5 columns', 140], ['2 columns', 190]], text: [7], dpi: 300, note: 'Subscripts and superscripts may be 6 pt. Pictures with lettering need 500 dpi and line art 1000.', source: 'https://www.elsevier.com/about/policies-and-standards/author/artwork-and-media-instructions/artwork-sizing' },
  { name: 'EMBO Journal', columns: [['1 column', 87], ['full width', 180]], dpi: 300, note: 'Line art, and pictures with line art, need 600 dpi.', source: 'https://link.springer.com/journal/44318/submission-guidelines' },
  { name: 'Frontiers', columns: [['1 column', 85], ['2 columns', 180]], text: [8], line: [2], dpi: 300, source: 'https://www.frontiersin.org/guidelines/author-guidelines' },
  { name: 'Journal of Biological Chemistry', columns: [['1 column', 85], ['1.5 columns', 127], ['2 columns', 175]], height: 150, dpi: 300, note: 'The smallest letters should be 2 mm high, which this does not check.', source: 'https://www.jbc.org/content/authorinfo' },
  { name: 'Journal of Cell Biology', columns: [['largest width', 175]], height: 228, text: [5], line: [0.5, 1], dpi: 300, note: '8 pt for most text; 5 pt only for subscripts and superscripts. 600 dpi is recommended for pictures with lettering; line art needs 1000.', source: 'https://rupress.org/jcb/pages/fig-vid-guidelines' },
  { name: NAR, columns: [['1 column', 84], ['2 columns', 178]], height: 230, text: [5], dpi: 300, source: 'https://academic.oup.com/nargab/pages/author-guidelines' },
  { name: 'Nature', columns: [['1 column', 89], ['1.5 columns', 136], ['2 columns', 183]], height: 170, text: [5, 7], note: 'The panel letters are 8 pt bold.', source: 'https://research-figure-guide.nature.com/figures/building-and-exporting-figure-panels/' },
  { name: 'Nature Communications', columns: [['1 column', 88], ['2 columns', 180]], source: 'https://www.nature.com/ncomms/submit/how-to-submit' },
  { name: 'PLOS ONE', columns: [['text column', 132], ['largest width', 190.5]], height: 222.3, text: [8, 12], dpi: 300, note: 'PLOS takes TIFF or EPS, at no more than 600 dpi.', source: 'https://journals.plos.org/plosone/s/figures' },
  { name: 'PNAS', columns: [['1 column', 87], ['1.5 columns', 114], ['2 columns', 178]], height: 225, text: [6], line: [0.25], dpi: 300, note: 'Pictures with lettering: 600 to 900 dpi. Line art: 1000 to 1200.', source: 'https://www.pnas.org/pb-assets/authors/digitalart-1675347574760.pdf' },
  { name: 'Science', columns: [['1 column', 57], ['2 columns', 121], ['3 columns', 184]], text: [5], dpi: 300, source: 'https://www.science.org/content/page/instructions-preparing-revised-manuscript' },
  { name: 'Science Advances', columns: [['1 column', 90], ['2 columns', 184]], height: 227.5, text: [6], line: [0.28], dpi: 300, note: 'A height of 199 mm leaves room for the legend. Black-and-white line art needs 1200 dpi.', source: 'https://www.science.org/cms/asset/a720088d-4243-48fb-92d8-14a24f180a0f/sciadv_guide_to_preparing_figures_2026.pdf' },
].map((j) => ({ ...j, checked }));

const plain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** The journal a name means: its own name first, then one that starts with it ("Nat Commun" is not guessed). */
export function journalNamed(name) {
  const p = plain(name);
  if (!p) return null;
  const also = { cell: 'Cell Press', 'molecular cell': 'Cell Press', 'mol cell': 'Cell Press', 'cell reports': 'Cell Press', jbc: 'Journal of Biological Chemistry', 'j biol chem': 'Journal of Biological Chemistry', jcb: 'Journal of Cell Biology', 'j cell biol': 'Journal of Cell Biology',
    'nat commun': 'Nature Communications', 'sci adv': 'Science Advances', 'the embo journal': 'EMBO Journal', 'nar cancer': NAR, 'nar genomics and bioinformatics': NAR, elsevier: 'Elsevier journals', acs: 'ACS journals', plos: 'PLOS ONE' }[p];
  return JOURNALS.find((j) => j.name === also || plain(j.name) === p) || null;
}

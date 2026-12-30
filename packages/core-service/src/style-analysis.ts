import { StyleMetricSchema, type StyleDeviation } from '@worldforge/contracts';

export type StyleParagraph = { readonly text: string; readonly blockType: string };
type Metrics = StyleDeviation['measured'];
type MetricName = StyleDeviation['deviations'][number]['metric'];

// Counts describe the submitted writing, not its literary quality or narrative meaning.
const minimumCharacters = 120;
const minimumSentences = 6;

const metricFloors: Readonly<Record<MetricName, number>> = {
  averageSentenceCharacters: 4,
  averageParagraphCharacters: 8,
  dialogueRatio: 0.15,
  shortSentenceRatio: 0.2,
  sentenceLengthVariation: 0.15,
  pausePunctuationRatio: 0.03,
  questionExclamationRatio: 0.15,
  firstPersonMarkerRatio: 0.015,
  thirdPersonMarkerRatio: 0.015,
  connectiveMarkerRatio: 0.015,
  modalParticleRatio: 0.02,
  dialogueAttributionRatio: 0.12,
  repeatedPhraseRatio: 0.08,
};

const metricNames = Object.keys(metricFloors) as MetricName[];
const quotePattern = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu;

function countMatches(text: string, pattern: RegExp): number {
  let count = 0;
  while (pattern.exec(text)) count++;
  pattern.lastIndex = 0;
  return count;
}

function length(text: string): number {
  return Array.from(text).length;
}

function ratio(numerator: number, denominator: number): number {
  return denominator > 0 ? Math.min(1, numerator / denominator) : 0;
}

function phraseRepetition(paragraphs: readonly string[]): number {
  const seen = new Set<string>();
  let repeated = 0;
  let total = 0;
  for (const paragraph of paragraphs) {
    for (const segment of paragraph.split(/[^\p{L}\p{N}]+/u)) {
      const characters = Array.from(segment);
      for (let index = 0; index + 4 <= characters.length; index++) {
        const phrase = characters.slice(index, index + 4).join('');
        if (seen.has(phrase)) repeated++;
        else seen.add(phrase);
        total++;
      }
    }
  }
  return ratio(repeated, total);
}

export function measureStyle(paragraphs: readonly StyleParagraph[]): Metrics {
  const prose = paragraphs
    .filter((entry) => entry.blockType === 'paragraph' || entry.blockType === 'dialogue')
    .map((entry) => ({ ...entry, text: entry.text.replace(/\s+/gu, ' ').trim() }))
    .filter((entry) => entry.text.length > 0);
  const sentenceLengths = prose.flatMap((entry) =>
    entry.text
      .split(/[。！？!?…]+/u)
      .map((sentence) => length(sentence.replace(/^[”」』"\s]+|[“「『"\s]+$/gu, '')))
      .filter((size) => size > 0),
  );
  const characters = prose.reduce((total, entry) => total + length(entry.text), 0);
  const sentences = sentenceLengths.length;
  const sentenceMean = sentences
    ? sentenceLengths.reduce((total, size) => total + size, 0) / sentences
    : 0;
  let dialogueCharacters = 0;
  let dialogueUnits = 0;
  let attribution = 0;
  const narrativeParts: string[] = [];
  for (const entry of prose) {
    if (entry.blockType === 'dialogue') {
      dialogueCharacters += length(entry.text);
      dialogueUnits++;
      continue;
    }
    const quotations = [...entry.text.matchAll(quotePattern)];
    dialogueCharacters += quotations.reduce((total, quote) => total + length(quote[0]), 0);
    dialogueUnits += quotations.length;
    const narration = entry.text.replace(quotePattern, ' ');
    narrativeParts.push(narration);
    if (quotations.length) {
      attribution += countMatches(
        narration,
        /(?:说道|答道|问道|低声说|轻声说|反问|笑道|喊道|说|问|答|道)(?=[：:，,。！？!?\s]|$)/gu,
      );
    }
  }
  const narrative = narrativeParts.join('\n');
  const narrativeCharacters = length(narrative.replace(/\s+/gu, ''));
  const combined = prose.map((entry) => entry.text).join('\n');
  return StyleMetricSchema.parse({
    averageSentenceCharacters: sentences ? characters / sentences : 0,
    averageParagraphCharacters: prose.length ? characters / prose.length : 0,
    dialogueRatio: ratio(dialogueCharacters, characters),
    shortSentenceRatio: ratio(sentenceLengths.filter((size) => size <= 12).length, sentences),
    sentenceLengthVariation: sentenceMean
      ? ratio(
          sentenceLengths.reduce((total, size) => total + Math.abs(size - sentenceMean), 0),
          2 * sentences * sentenceMean,
        )
      : 0,
    pausePunctuationRatio: ratio(countMatches(combined, /[，、；：,;:]/gu), characters),
    questionExclamationRatio: ratio(countMatches(combined, /[！？!?]/gu), sentences),
    firstPersonMarkerRatio: ratio(
      countMatches(narrative, /我(?:们)?|咱(?:们)?/gu),
      narrativeCharacters,
    ),
    thirdPersonMarkerRatio: ratio(
      countMatches(narrative, /[他她它](?:们)?/gu),
      narrativeCharacters,
    ),
    connectiveMarkerRatio: ratio(
      countMatches(
        narrative,
        /然而|不过|但是|于是|因此|因为|所以|随即|随后|与此同时|仿佛|似乎|宛如/gu,
      ),
      narrativeCharacters,
    ),
    modalParticleRatio: ratio(countMatches(combined, /[吧嘛呢啊呀么哇呐]/gu), characters),
    dialogueAttributionRatio: ratio(attribution, dialogueUnits),
    repeatedPhraseRatio: phraseRepetition(prose.map((entry) => entry.text)),
    sampleCharacters: countMatches(combined, /[\p{L}\p{N}]/gu),
    sampleSentences: sentences,
  });
}

export function hasSufficientStyleText(metrics: Metrics): boolean {
  return (
    (metrics.sampleCharacters ?? 0) >= minimumCharacters &&
    (metrics.sampleSentences ?? 0) >= minimumSentences
  );
}

export function styleDeviations(
  measured: Metrics,
  target: Metrics,
  references: readonly Metrics[] = [],
): StyleDeviation['deviations'] {
  const deviations: StyleDeviation['deviations'] = [];
  for (const metric of metricNames) {
    const actual = measured[metric];
    const expected = target[metric];
    if (actual === undefined || expected === undefined) continue;
    // The range of independent author samples preserves ordinary variation (e.g. a
    // dialogue scene versus a quiet description). No single average is a mandate.
    const values = references.flatMap((entry) => {
      const value = entry[metric];
      return value === undefined ? [] : [value];
    });
    const lower = Math.min(expected, ...values);
    const upper = Math.max(expected, ...values);
    const boundary = actual < lower ? lower : actual > upper ? upper : actual;
    const absoluteDifference = Math.abs(actual - boundary);
    const relativeDifference = absoluteDifference / Math.max(metricFloors[metric], boundary);
    if (absoluteDifference >= metricFloors[metric] && relativeDifference > 0.35) {
      deviations.push({ metric, relativeDifference });
    }
  }
  return deviations;
}

// Weight each author-selected chapter equally: a very long battle should not erase
// a shorter dialogue sample from the profile. The raw counts remain descriptive.
export function summarizeStyle(samples: readonly Metrics[]): Metrics | null {
  if (!samples.length) return null;
  const summary = Object.fromEntries(
    metricNames.flatMap((name) => {
      const values = samples.flatMap((sample) => {
        const value = sample[name];
        return value === undefined ? [] : [value];
      });
      return values.length
        ? [[name, values.reduce((total, value) => total + value, 0) / values.length]]
        : [];
    }),
  );
  return StyleMetricSchema.parse({
    ...summary,
    sampleCharacters: samples.reduce((total, sample) => total + (sample.sampleCharacters ?? 0), 0),
    sampleSentences: samples.reduce((total, sample) => total + (sample.sampleSentences ?? 0), 0),
  });
}

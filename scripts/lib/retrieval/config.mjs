export const retrievalDefaults = {
  rrfK: { and: 60, or: 60, trigram: 60, edge: 60 },

  trigramThreshold: 0.4,

  weighting: {
    base: { and: 1.0, or: 1.0, trigram: 0.0 },
    rareTermBoost: { and: 1.8, trigram: 0.0 },
    typoBoost: { trigram: 1.5, and: -0.8 },
    entityBoost: { and: 2.0 },
    rareIdfFloor: 5.0,
    oovRatioFloor: 0.34,
    typoMaxTerms: 6,
  },

  dates: {
    referenceIso: null,
    templates: [
      "in-month-year", "that-season-of-year", "before-year",
      "after-year", "in-year", "last-month", "around-month",
    ],
  },
};

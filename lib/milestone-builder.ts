import {
  DEFAULT_MILESTONE_PRESET,
  MAX_MILESTONES,
  MIN_MILESTONES,
  validateMilestoneInputs,
} from './escrow-engine.ts';
import {
  allocateMilestoneAmountsMinor,
  computeFeeSplitMinor,
  fromMinorUnits,
  toMinorUnits,
} from './ledger.ts';
import type {
  Currency,
  EscrowMilestoneInput,
  EscrowMode,
  Lang,
} from './types';

export type MilestonePresetId =
  | 'standard_30_40_30'
  | 'split_50_50'
  | 'sprint_25_25_25_25';

export type MilestoneDraft = {
  id: string;
  title: string;
  percentageRaw: string;
};

export type MilestonePresetDefinition = {
  id: MilestonePresetId;
  badge: string;
  label: Record<Lang, string>;
  items: Record<Lang, readonly EscrowMilestoneInput[]>;
};

export const MILESTONE_PRESETS: readonly MilestonePresetDefinition[] = [
  {
    id: 'standard_30_40_30',
    badge: '30 / 40 / 30 %',
    label: {
      fr: 'Standard 3 jalons',
      en: 'Standard 3-stage',
    },
    items: {
      fr: DEFAULT_MILESTONE_PRESET,
      en: [
        { title: 'Kickoff Deposit', percentage: 30 },
        { title: 'Midway Delivery', percentage: 40 },
        { title: 'Final Sign-off', percentage: 30 },
      ],
    },
  },
  {
    id: 'split_50_50',
    badge: '50 / 50 %',
    label: {
      fr: 'Acompte & Solde',
      en: 'Deposit & Balance',
    },
    items: {
      fr: [
        { title: 'Acompte Commande', percentage: 50 },
        { title: 'Solde à la Livraison', percentage: 50 },
      ],
      en: [
        { title: 'Order Deposit', percentage: 50 },
        { title: 'Delivery Balance', percentage: 50 },
      ],
    },
  },
  {
    id: 'sprint_25_25_25_25',
    badge: '25 × 4 %',
    label: {
      fr: '4 Sprints égaux',
      en: '4 Equal Sprints',
    },
    items: {
      fr: [
        { title: 'Jalon 1 · Cadrage', percentage: 25 },
        { title: 'Jalon 2 · Build Alpha', percentage: 25 },
        { title: 'Jalon 3 · Beta & QA', percentage: 25 },
        { title: 'Jalon 4 · Mise en Prod', percentage: 25 },
      ],
      en: [
        { title: 'Phase 1 · Discovery', percentage: 25 },
        { title: 'Phase 2 · Alpha Build', percentage: 25 },
        { title: 'Phase 3 · Beta & QA', percentage: 25 },
        { title: 'Phase 4 · Final Handover', percentage: 25 },
      ],
    },
  },
];

export type MilestoneRowEvaluation = {
  id: string;
  parsedPercentage: number | null;
  titleValid: boolean;
  percentageValid: boolean;
};

export type MilestoneValidationSummary = {
  isValid: boolean;
  countValid: boolean;
  totalPercentage: number;
  remainingPercentage: number;
  isSumValid: boolean;
  rows: MilestoneRowEvaluation[];
  normalizedInputs: EscrowMilestoneInput[] | null;
  summaryError: string | null;
};

export type MilestoneAllocationPreview = {
  index: number;
  title: string;
  percentage: number;
  gross: number;
  fee: number;
  net: number;
};

export type EscrowPreviewBreakdown = {
  gross: number;
  fee: number;
  net: number;
  grossMinor: number;
  feeMinor: number;
  netMinor: number;
  milestones: MilestoneAllocationPreview[];
};

export function createMilestoneDraftsFromPreset(
  presetId: MilestonePresetId,
  lang: Lang
): MilestoneDraft[] {
  const preset =
    MILESTONE_PRESETS.find((item) => item.id === presetId) ?? MILESTONE_PRESETS[0];
  return preset.items[lang].map((item, idx) => ({
    id: `ms-draft-${preset.id}-${idx + 1}`,
    title: item.title,
    percentageRaw: String(item.percentage),
  }));
}

export function createEmptyMilestoneDraft(
  index: number,
  lang: Lang,
  suggestedPercentage = 0
): MilestoneDraft {
  const pct =
    Number.isSafeInteger(suggestedPercentage) &&
    suggestedPercentage >= 1 &&
    suggestedPercentage <= 100
      ? suggestedPercentage
      : 10;

  return {
    id: `ms-draft-custom-${index}-${Date.now()}`,
    title: lang === 'fr' ? `Jalon ${index}` : `Milestone ${index}`,
    percentageRaw: String(pct),
  };
}

export function rebalanceMilestonePercentages(
  drafts: readonly MilestoneDraft[]
): MilestoneDraft[] {
  const count = drafts.length;
  if (count === 0) return [];

  const base = Math.floor(100 / count);
  const remainder = 100 - base * count;

  return drafts.map((draft, idx) => ({
    ...draft,
    percentageRaw: String(base + (idx < remainder ? 1 : 0)),
  }));
}

function parseIntegerPercentage(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    return null;
  }
  return parsed;
}

export function evaluateMilestoneDrafts(
  drafts: readonly MilestoneDraft[],
  lang: Lang
): MilestoneValidationSummary {
  const countValid =
    drafts.length >= MIN_MILESTONES && drafts.length <= MAX_MILESTONES;

  let totalPercentage = 0;
  let allRowsValid = true;
  const candidateInputs: EscrowMilestoneInput[] = [];

  const rows: MilestoneRowEvaluation[] = drafts.map((draft) => {
    const trimmedTitle = draft.title.trim();
    const titleValid = trimmedTitle.length >= 2;
    const parsedPercentage = parseIntegerPercentage(draft.percentageRaw);
    const percentageValid = parsedPercentage !== null;

    if (parsedPercentage !== null) {
      totalPercentage += parsedPercentage;
    }
    if (!titleValid || !percentageValid) {
      allRowsValid = false;
    } else {
      candidateInputs.push({
        title: trimmedTitle,
        percentage: parsedPercentage,
      });
    }

    return {
      id: draft.id,
      parsedPercentage,
      titleValid,
      percentageValid,
    };
  });

  const remainingPercentage = 100 - totalPercentage;
  const isSumValid = totalPercentage === 100;

  let normalizedInputs: EscrowMilestoneInput[] | null = null;
  let summaryError: string | null = null;

  if (!countValid) {
    summaryError =
      lang === 'fr'
        ? `Le mode jalons requiert entre ${MIN_MILESTONES} et ${MAX_MILESTONES} étapes.`
        : `Milestone mode requires between ${MIN_MILESTONES} and ${MAX_MILESTONES} stages.`;
  } else if (!allRowsValid) {
    summaryError =
      lang === 'fr'
        ? 'Chaque jalon doit avoir un intitulé (2+ car.) et un pourcentage entier entre 1 et 100 %.'
        : 'Each milestone needs a title (2+ chars) and an integer percentage between 1 and 100%.';
  } else if (!isSumValid) {
    summaryError =
      lang === 'fr'
        ? `La somme des jalons doit être égale à 100 % (actuellement ${totalPercentage} %).`
        : `Milestone percentages must total exactly 100% (currently ${totalPercentage}%).`;
  } else {
    const engineCheck = validateMilestoneInputs(candidateInputs);
    if (engineCheck.ok) {
      normalizedInputs = engineCheck.normalized;
    } else {
      summaryError = engineCheck.error;
    }
  }

  return {
    isValid: normalizedInputs !== null,
    countValid,
    totalPercentage,
    remainingPercentage,
    isSumValid,
    rows,
    normalizedInputs,
    summaryError,
  };
}

export function computeEscrowPreviewBreakdown(
  amount: number,
  currency: Currency,
  escrowMode: EscrowMode,
  normalizedMilestones: readonly EscrowMilestoneInput[] | null
): EscrowPreviewBreakdown {
  if (!Number.isFinite(amount) || amount <= 0) {
    return {
      gross: 0,
      fee: 0,
      net: 0,
      grossMinor: 0,
      feeMinor: 0,
      netMinor: 0,
      milestones: [],
    };
  }

  const grossMinor = toMinorUnits(amount, currency);
  const { feeMinor, netMinor } = computeFeeSplitMinor(grossMinor);
  const gross = fromMinorUnits(grossMinor, currency);
  const fee = fromMinorUnits(feeMinor, currency);
  const net = fromMinorUnits(netMinor, currency);

  if (
    escrowMode !== 'MILESTONE' ||
    !normalizedMilestones ||
    normalizedMilestones.length < MIN_MILESTONES
  ) {
    return {
      gross,
      fee,
      net,
      grossMinor,
      feeMinor,
      netMinor,
      milestones: [],
    };
  }

  const sumPct = normalizedMilestones.reduce((acc, m) => acc + m.percentage, 0);
  if (sumPct !== 100) {
    return {
      gross,
      fee,
      net,
      grossMinor,
      feeMinor,
      netMinor,
      milestones: [],
    };
  }

  const allocated = allocateMilestoneAmountsMinor(
    grossMinor,
    normalizedMilestones.map((m) => m.percentage)
  );

  const milestones: MilestoneAllocationPreview[] = normalizedMilestones.map(
    (m, idx) => ({
      index: idx + 1,
      title: m.title,
      percentage: m.percentage,
      gross: fromMinorUnits(allocated[idx].grossMinor, currency),
      fee: fromMinorUnits(allocated[idx].feeMinor, currency),
      net: fromMinorUnits(allocated[idx].netMinor, currency),
    })
  );

  return {
    gross,
    fee,
    net,
    grossMinor,
    feeMinor,
    netMinor,
    milestones,
  };
}

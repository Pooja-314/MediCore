/** Synthetic lab test catalog with reference metadata (for demo/validation only — not clinical guidance). */
export interface Analyte { name: string; unit: string; low?: number; high?: number }
export const LAB_CATALOG: Record<string, { name: string; analytes: Analyte[] }> = {
  CBC: {
    name: "Complete Blood Count",
    analytes: [
      { name: "Hemoglobin", unit: "g/dL", low: 12, high: 17.5 },
      { name: "WBC", unit: "10^3/uL", low: 4, high: 11 },
      { name: "Platelets", unit: "10^3/uL", low: 150, high: 450 },
    ],
  },
  BMP: {
    name: "Basic Metabolic Panel",
    analytes: [
      { name: "Glucose", unit: "mg/dL", low: 70, high: 99 },
      { name: "Sodium", unit: "mmol/L", low: 135, high: 145 },
      { name: "Potassium", unit: "mmol/L", low: 3.5, high: 5.1 },
      { name: "Creatinine", unit: "mg/dL", low: 0.6, high: 1.3 },
    ],
  },
  LIPID: {
    name: "Lipid Panel",
    analytes: [
      { name: "Total Cholesterol", unit: "mg/dL", high: 200 },
      { name: "LDL", unit: "mg/dL", high: 130 },
      { name: "HDL", unit: "mg/dL", low: 40 },
    ],
  },
  HBA1C: { name: "Hemoglobin A1c", analytes: [{ name: "HbA1c", unit: "%", high: 5.7 }] },
  TSH: { name: "Thyroid Stimulating Hormone", analytes: [{ name: "TSH", unit: "mIU/L", low: 0.4, high: 4.0 }] },
  UA: { name: "Urinalysis", analytes: [{ name: "Specific Gravity", unit: "", low: 1.005, high: 1.03 }] },
};

export function rangeText(a: Analyte) {
  if (a.low !== undefined && a.high !== undefined) return `${a.low}-${a.high}`;
  if (a.high !== undefined) return `<${a.high}`;
  if (a.low !== undefined) return `>${a.low}`;
  return "";
}

export function computeFlag(a: Analyte | undefined, value: number | null): "NORMAL" | "LOW" | "HIGH" | "CRITICAL" {
  if (!a || value === null) return "NORMAL";
  if (a.low !== undefined && value < a.low * 0.6) return "CRITICAL";
  if (a.high !== undefined && value > a.high * 1.6) return "CRITICAL";
  if (a.low !== undefined && value < a.low) return "LOW";
  if (a.high !== undefined && value > a.high) return "HIGH";
  return "NORMAL";
}

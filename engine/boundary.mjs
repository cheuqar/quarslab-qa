import { citations, isText, requireContract } from './contracts.mjs';

const decimal = /^-?\d{1,15}(?:\.\d{1,9})?$/u;
const positions = ['below', 'equal', 'above'];

function scaled(text, precision) {
  const [whole, fraction = ''] = text.replace(/^-/, '').split('.');
  const value = BigInt(whole + fraction.padEnd(precision, '0'));
  return text.startsWith('-') ? -value : value;
}

function literal(value, precision) {
  const digits = (value < 0n ? -value : value).toString().padStart(precision + 1, '0');
  const number = precision ? `${digits.slice(0, -precision)}.${digits.slice(-precision)}` : digits;
  return (value < 0n ? '-' : '') + number;
}

export function boundaryData(value, sourceMap) {
  const { field, threshold, increment, basis } = value;
  requireContract(isText(field) && field.length <= 120 && isText(threshold) && decimal.test(threshold)
    && isText(increment) && decimal.test(increment) && isText(basis),
  'Identify one field, a literal decimal threshold and increment, and the authority for both.');
  const references = citations(value.citations, sourceMap);
  const precision = Math.max(threshold.split('.')[1]?.length ?? 0, increment.split('.')[1]?.length ?? 0);
  const at = scaled(threshold, precision);
  const step = scaled(increment, precision);
  requireContract(step > 0n, 'The increment must be positive. Ask for clarification if it is unknown.');
  return {
    field, threshold, increment, basis, citations: references,
    cases: positions.map((position, index) => ({ position, value: literal(at + BigInt(index - 1) * step, precision) })),
  };
}

export function requireBoundaryValue(testCase, boundary) {
  requireContract(testCase.testData.some(({ name, value }) => name === boundary.field && value === boundary.value),
    `Freeze the boundary input named ${JSON.stringify(boundary.field)} to ${JSON.stringify(boundary.value)}.`);
}

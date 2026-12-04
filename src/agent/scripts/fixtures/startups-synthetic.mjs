// Structured data only. No addresses, domains, people, leads or contact actions.
export const startups = Object.freeze(Array.from({ length: 20 }, (_, index) => Object.freeze({
  id: `synthetic-startup-${String(index + 1).padStart(2, '0')}`,
  name: `Fictional startup ${index + 1}`,
  sector: ['software', 'energy', 'education', 'logistics'][index % 4],
  contacts: Object.freeze([]),
  fictional: true,
})));

// Real service categories only — NO dummy or fake helper profiles.
const CATEGORIES = [
  { id: 'maid', label: 'Home Maid', color: '#FF6B6B', emoji: '🧹', searchHint: 'housekeeping / domestic help' },
  { id: 'cook', label: 'Home Cook', color: '#FF9F43', emoji: '🍳', searchHint: 'home cook / tiffin / catering' },
  { id: 'plumber', label: 'Plumber', color: '#0ABDE3', emoji: '🔧', searchHint: 'plumber / plumbing service' },
  { id: 'electrician', label: 'Electrician', color: '#6C5CE7', emoji: '⚡', searchHint: 'electrician / electrical repair' },
  { id: 'appliances', label: 'Appliances', color: '#2E86DE', emoji: '🧊', searchHint: 'AC, fridge, washing machine, RO repair' },
  { id: 'carpenter', label: 'Carpenter', color: '#E17055', emoji: '🪚', searchHint: 'carpenter / furniture repair' },
  { id: 'cleaning', label: 'Deep Clean', color: '#FD79A8', emoji: '🫧', searchHint: 'cleaning / laundry service' }
];

module.exports = { CATEGORIES };

/**
 * Shared formatting utilities.
 */

const CITY_NAMES: Record<string, string> = {
  new_york: 'New York',
  los_angeles: 'Los Angeles',
  miami: 'Miami',
  chicago: 'Chicago',
  houston: 'Houston',
  detroit: 'Detroit',
  amsterdam: 'Amsterdam',
  medellin: 'Medellín',
  tijuana: 'Tijuana',
};

export function formatCity(city: string): string {
  return CITY_NAMES[city] ?? city.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

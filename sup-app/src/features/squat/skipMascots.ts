import type { InsightColor } from '../../services/ai/aiProvider';

export const SKIPPER_MASCOTS: Record<InsightColor, number> = {
  green: require('../../../assets/images/green_mascot.png'),
  yellow: require('../../../assets/images/yellow_mascot.png'),
  red: require('../../../assets/images/red_mascot.png'),
};
export const SKIPPER_BORDERS: Record<InsightColor, string> = {
  green: '#4CAF50', yellow: '#F5C842', red: '#EC555E',
};

import { useColorScheme } from 'react-native';

export interface Theme {
  background: string;
  surface: string;
  surfaceAlt: string;
  text: string;
  textMuted: string;
  border: string;
  accent: string;
  accentSoft: string;
  accentGradient: readonly [string, string];
  iconBgBlue: string;
  iconBgPurple: string;
  purple: string;
  danger: string;
  dangerSoft: string;
  success: string;
}

export const palette: { light: Theme; dark: Theme } = {
  light: {
    background: '#F4F6FB',
    surface: '#FFFFFF',
    surfaceAlt: '#ECEFF6',
    text: '#111827',
    textMuted: '#6B7280',
    border: '#E2E5EE',
    accent: '#0B5FFF',
    accentSoft: '#E5EEFF',
    accentGradient: ['#2E7CFF', '#0B5FFF'],
    iconBgBlue: '#E5EEFF',
    iconBgPurple: '#F1E9FF',
    purple: '#7C4DFF',
    danger: '#DC2626',
    dangerSoft: '#FCE8E6',
    success: '#16A34A',
  },
  dark: {
    background: '#0B0D12',
    surface: '#161922',
    surfaceAlt: '#1E222D',
    text: '#F3F4F6',
    textMuted: '#9CA3AF',
    border: '#272C38',
    accent: '#4C8DFF',
    accentSoft: '#1B2A4A',
    accentGradient: ['#3D7BFF', '#1746B8'],
    iconBgBlue: '#1B2A4A',
    iconBgPurple: '#2A2044',
    purple: '#9A7BFF',
    danger: '#F87171',
    dangerSoft: '#3A1F1F',
    success: '#4ADE80',
  },
};

export function useTheme(): Theme {
  const scheme = useColorScheme();
  return scheme === 'dark' ? palette.dark : palette.light;
}

import { ScanPage } from './types';

export type TabParamList = {
  Home: undefined;
  Scanner: undefined;
  Settings: undefined;
};

export type RootStackParamList = {
  Tabs: undefined;
  Scan: undefined;
  Camera: undefined;
  Review: { pages: ScanPage[] };
  AllDocuments: undefined;
};

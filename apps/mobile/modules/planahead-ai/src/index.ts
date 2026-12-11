import { requireOptionalNativeModule } from 'expo-modules-core';

export interface PlanAheadAiNative {
  deviceInfo(): { ramGb: number; abi64: boolean; sdk: number; supported: boolean };
  generate(modelPath: string, prompt: string): Promise<string>;
  unload(): Promise<void>;
}

/** Null where the module isn't built (for example Expo Go). */
export default requireOptionalNativeModule<PlanAheadAiNative>('PlanAheadAi');

/**
 * Test double for FeatureManagementService with every feature on and the
 * catalog's default prices. Used by other modules' unit tests.
 */
export function allFeaturesOn() {
  const ok = () => jest.fn().mockResolvedValue(undefined);
  return {
    assertEnabled: ok(),
    assertLocalUpload: ok(),
    assertUrlImport: ok(),
    assertPublishing: ok(),
    assertScheduling: ok(),
    validateFeatureAccess: ok(),
    isFeatureEnabled: jest.fn().mockResolvedValue(true),
    getFeatureCreditCost: jest.fn().mockResolvedValue(null),
    getFeatureConfig: jest.fn().mockResolvedValue({}),
    enhancementRates: jest.fn().mockResolvedValue({}),
    // 0 keeps other modules' cost assertions about clips + hooks only.
    captionCredits: jest.fn().mockResolvedValue(0),
    hookCredits: jest.fn(async (kind: string): Promise<number> => (kind === 'headline' ? 1 : 2)),
  };
}

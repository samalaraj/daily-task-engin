Pod::Spec.new do |s|
  s.name           = 'PlanAheadAi'
  s.version        = '0.2.0'
  s.summary        = 'PlanAhead on-phone AI for Talk (LiteRT-LM, the same engine and model file as Android)'
  s.author         = 'PlanAhead'
  s.homepage       = 'https://example.invalid/planahead'
  s.license        = 'UNLICENSED'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'

  # Google's LiteRT-LM framework has no x86_64 (Intel) simulator slice, so the simulator build is
  # arm64 only (Apple-silicon Macs). Real iPhones are always arm64.
  s.pod_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }
  s.user_target_xcconfig = { 'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'x86_64' }

  # Google's LiteRT-LM Swift package (a prebuilt framework), through React Native's helper.
  spm_dependency(s,
    url: 'https://github.com/google-ai-edge/LiteRT-LM',
    requirement: { kind: 'exactVersion', version: '0.20.2' },
    products: ['LiteRTLM']
  )
end

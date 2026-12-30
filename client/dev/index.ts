import '../structured-clone-shim'
import 'blobatar/motion.css'

// Load only the selected sandbox. Each sandbox installs its own mocks.
globalThis.__init = async element => {
  switch (location.pathname) {
    case '/dev/workspace-onboarding/preview': {
      const { mountWorkspaceOnboardingPreview } =
        await import('../features/dev/workspace-onboarding-preview')
      await mountWorkspaceOnboardingPreview(element)
      break
    }
    default:
      element.textContent = 'Unknown dev sandbox'
  }
}

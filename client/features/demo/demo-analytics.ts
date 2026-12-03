type DemoClick = 'demo_set_up_clicked' | 'demo_sign_in_clicked'

// The hosted shell owns analytics and consent. Local installs have no listener.
export function captureDemoClick(event: DemoClick) {
  window.dispatchEvent(new CustomEvent('moi:demo-click', { detail: event }))
}

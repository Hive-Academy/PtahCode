/**
 * Shared Overlay Utilities - Barrel Export
 */

export * from './connected-overlay-watch';
// `overlay-first-paint` stays internal on purpose. Its directive pre-empts the
// CDK's first position apply, which also sets the strategy's last position
// before `CdkConnectedOverlay` installs its `positionChange` relay. Inside this
// library no template binds `positionChange`; a consumer that did could lose a
// deduplicated event on reopen. Import it by path from a component in here.
export * from './overlay-positions';
export * from './overlay.types';

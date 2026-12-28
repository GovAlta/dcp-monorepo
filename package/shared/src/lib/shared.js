import { JSDOM } from 'jsdom';

export function jsdomPolyfill() {
  return {
    name: 'jsdom-polyfill',
    enforce: 'pre',
    configureServer() {
      const { window } = new JSDOM('<!DOCTYPE html>');

      global.HTMLElement = window.HTMLElement;
      global.customElements = window.customElements;
    },
  };
}

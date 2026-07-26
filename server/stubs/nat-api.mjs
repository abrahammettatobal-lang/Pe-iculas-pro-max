export default function createNatAPI() {
  return {
    on() {},
    destroy() {},
    map() {
      return Promise.resolve();
    },
    unmap() {
      return Promise.resolve();
    }
  };
}

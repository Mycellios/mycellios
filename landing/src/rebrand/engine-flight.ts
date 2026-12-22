import * as THREE from "three";
import { createWorld } from "./engine-world";

// Times are relative to the moment the question leaves the first room.
const ease = THREE.MathUtils.smoothstep;
const opacity = (time: number) => ease(time, 3.5, 4.6) * (1 - ease(time, 11.4, 12.5));

export function createFlight() {
  const world = createWorld();
  const eye = new THREE.Vector3();
  const aim = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const buffer = new THREE.WebGLRenderTarget(1, 1, { colorSpace: THREE.SRGBColorSpace });
  const overlay = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({
    map: buffer.texture, transparent: true, depthTest: false, depthWrite: false,
  }));
  const screen = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  screen.position.z = 1;
  return {
    worldOnly: (time: number) => opacity(time) === 1,
    frame(camera: THREE.PerspectiveCamera, time: number, aspect: number) {
      const wide = ease(time, 0, 2.6) * (1 - ease(time, 12.7, 15));
      if (!wide) return 0;
      // Rise past the rooms, then orbit one block as the signal reaches the skyline.
      const arc = time < 8 ? time : time - 6;
      const angle = -Math.PI / 3 + (arc - 3) * .09;
      const distance = 4 + arc * 2;
      eye.set(Math.sin(angle) * distance, 13 + arc * 1.4, Math.cos(angle) * distance);
      aim.set(Math.sin(angle) * 40, 0, Math.cos(angle) * 40);
      camera.getWorldDirection(direction).multiplyScalar(24).add(camera.position).lerp(aim, wide);
      camera.position.lerp(eye, wide);
      camera.lookAt(direction);
      camera.fov = THREE.MathUtils.lerp(camera.fov, aspect < 1.6 ? 62 : 46, wide);
      camera.updateProjectionMatrix();
      return wide;
    },
    draw(renderer: THREE.WebGLRenderer, city: THREE.Scene, camera: THREE.Camera, time: number, aspect: number) {
      const blend = opacity(time);
      if (!blend) return renderer.render(city, camera);
      if (blend < 1) {
        buffer.setSize(renderer.domElement.width, renderer.domElement.height);
        renderer.setRenderTarget(buffer);
        renderer.render(city, camera);
        renderer.setRenderTarget(null);
      }
      world.draw(renderer, (time - 3.5) / 9, aspect);
      if (blend === 1) return;
      overlay.material.opacity = 1 - blend;
      const clear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(overlay, screen);
      renderer.autoClear = clear;
    },
    destroy() {
      buffer.dispose();
      overlay.geometry.dispose();
      overlay.material.dispose();
      world.destroy();
    },
  };
}

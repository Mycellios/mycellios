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
  // Copy the finished city frame so the lights keep the same antialiasing and
  // tone mapping throughout both dissolves. The pixels are already display RGB.
  const overlay = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { image: { value: null }, alpha: { value: 1 } },
    vertexShader: "varying vec2 p; void main(){ p = uv; gl_Position = vec4(position.xy,0.,1.); }",
    fragmentShader: "varying vec2 p; uniform sampler2D image; uniform float alpha; void main(){ gl_FragColor = vec4(texture2D(image,p).rgb,alpha); }",
  }));
  let buffer: THREE.FramebufferTexture | undefined;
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
        const { width, height } = renderer.domElement;
        if (!buffer || buffer.image.width !== width || buffer.image.height !== height) {
          buffer?.dispose();
          buffer = new THREE.FramebufferTexture(width, height);
          overlay.material.uniforms.image!.value = buffer;
        }
        renderer.render(city, camera);
        renderer.copyFramebufferToTexture(buffer);
      }
      world.draw(renderer, (time - 3.5) / 9, aspect);
      if (blend === 1) return;
      overlay.material.uniforms.alpha!.value = 1 - blend;
      const clear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(overlay, screen);
      renderer.autoClear = clear;
    },
    destroy() {
      buffer?.dispose();
      overlay.geometry.dispose();
      overlay.material.dispose();
      world.destroy();
    },
  };
}

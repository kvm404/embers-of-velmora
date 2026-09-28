import * as THREE from 'three';
import { EffectComposer, RenderPass } from 'postprocessing';
import type { QualitySettings } from './Quality';

/**
 * Renderer, scene, main camera and the post-processing composer.
 * Post effects are added by fx/PostFX via `composer.addPass`.
 */
export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly composer: EffectComposer;
  readonly renderPass: RenderPass;
  readonly canvas: HTMLCanvasElement;
  /** Base FOV; CameraRig may add kicks on top. */
  baseFov = 70;

  constructor(container: HTMLElement, public quality: QualitySettings) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: false, // SMAA in post instead
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
      logarithmicDepthBuffer: false,
    });
    this.canvas = this.renderer.domElement;
    this.canvas.id = 'game-canvas';
    container.appendChild(this.canvas);

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Tone mapping is applied by the post-processing ToneMappingEffect.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(quality.pixelRatio);

    this.camera = new THREE.PerspectiveCamera(this.baseFov, 1, 0.1, 4000);
    this.camera.position.set(0, 20, 0);
    this.scene.add(this.camera); // so view-model children render

    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: 0,
    });
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  setQuality(q: QualitySettings): void {
    this.quality = q;
    this.renderer.setPixelRatio(q.pixelRatio);
    this.resize();
  }

  resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h, false);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }

  render(dt: number): void {
    this.composer.render(dt);
  }
}

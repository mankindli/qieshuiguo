
// Import THREE to provide access to its types and classes
import * as THREE from 'three';

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export enum GameStatus {
  IDLE = 'IDLE',
  PLAYING = 'PLAYING',
  GAMEOVER = 'GAMEOVER'
}

export interface GameObject {
  id: string;
  type: 'emoji' | 'star';
  emoji: string;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  rotation: THREE.Euler;
  rotationSpeed: THREE.Euler;
  mesh: THREE.Object3D;
  isSliced: boolean;
}

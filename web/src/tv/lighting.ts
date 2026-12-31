// Three.js works out every light for every pixel, also the ones that are switched off, whose cone falls
// elsewhere, or that shine on the far side. None of those add anything: skip them. The picture is the same.
import * as THREE from 'three';

const chunk = THREE.ShaderChunk as Record<string, string>;
const CALL = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
if (!chunk.lights_fragment_begin.includes(CALL)) console.warn('lighting: three.js has changed, every light is worked out in full');
chunk.lights_fragment_begin = chunk.lights_fragment_begin.replaceAll(CALL, `
		#if defined( STANDARD ) && ! defined( USE_CLEARCOAT ) && ! defined( USE_SHEEN )
		if ( dot( geometryNormal, directLight.direction ) > 0.0 && any( greaterThan( directLight.color, vec3( 0.0 ) ) ) )
		#endif
		{ ${CALL} }`);

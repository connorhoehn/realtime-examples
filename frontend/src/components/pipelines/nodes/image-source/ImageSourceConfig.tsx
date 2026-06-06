// frontend/src/components/pipelines/nodes/image-source/ImageSourceConfig.tsx
//
// Config panel for image-source node.
//
// TODO: delete after ui-components SDK swap stabilises.
// The ported version lives at @connorhoehn/ui-components/pipelines.

import type { CSSProperties } from 'react';
import type { ImageSourceNodeData } from '../../../../types/pipeline';
import { fieldStyle, colors } from '../../../../constants/styles';

export interface ImageSourceConfigProps {
  data: ImageSourceNodeData;
  onChange: (patch: Partial<ImageSourceNodeData>) => void;
}

const labelStyle: CSSProperties = { fontSize: 12, fontWeight: 600, color: colors.textSecondary };
const helpStyle: CSSProperties = { fontSize: 11, color: colors.textTertiaryStrong, marginTop: 2 };

export default function ImageSourceConfig({ data, onChange }: ImageSourceConfigProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 16px' }}>
      {/* Image ID */}
      <div>
        <label htmlFor="image-source-image-id" style={labelStyle}>
          Image ID <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(optional — can be set at run time)</span>
        </label>
        <input
          id="image-source-image-id"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.imageId ?? ''}
          onChange={(e) => onChange({ imageId: e.target.value.trim() || undefined })}
          placeholder="img_xxxxxxxx"
        />
        <div style={helpStyle}>
          The imageId of an image already in the blob store. Leave blank to have the trigger or a preceding step supply the image at runtime.
        </div>
      </div>

      {/* Output key */}
      <div>
        <label htmlFor="image-source-output-key" style={labelStyle}>
          Output key <span style={{ color: colors.textTertiaryStrong, fontWeight: 400 }}>(default: imageRef)</span>
        </label>
        <input
          id="image-source-output-key"
          type="text"
          spellCheck={false}
          style={{ ...fieldStyle, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}
          value={data.outputKey ?? ''}
          onChange={(e) => onChange({ outputKey: e.target.value.trim() || undefined })}
          placeholder="imageRef"
        />
        <div style={helpStyle}>
          The key written to pipeline context (accessible as <code>$.trigger.{'<key>'}</code> by downstream steps).
        </div>
      </div>
    </div>
  );
}

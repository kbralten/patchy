import React, { useRef, useState } from 'react';
import { Upload, FileJson, Image as ImageIcon } from 'lucide-react';

interface DropZoneProps {
  title: string;
  subtitle: string;
  multiple?: boolean;
  onImageFiles: (files: File[]) => void;
  onProfileFile?: (file: File) => void;
  compact?: boolean;
}

export const DropZone: React.FC<DropZoneProps> = ({
  title,
  subtitle,
  multiple = false,
  onImageFiles,
  onProfileFile,
  compact = false,
}) => {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const profileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const jsonFile = files.find((f) => f.name.toLowerCase().endsWith('.json'));
    const imageFiles = files.filter((f) => !f.name.toLowerCase().endsWith('.json'));

    if (jsonFile && onProfileFile) {
      onProfileFile(jsonFile);
    }
    if (imageFiles.length > 0) {
      onImageFiles(multiple ? imageFiles : [imageFiles[0]]);
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        handleFiles(e.dataTransfer.files);
      }}
      className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed transition-colors ${
        compact ? 'p-6' : 'p-10 max-w-xl w-full'
      } ${
        isDragging
          ? 'border-zinc-300 bg-zinc-800/80'
          : 'border-zinc-700 bg-zinc-800/40 hover:border-zinc-500'
      }`}
    >
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-zinc-800 border border-zinc-700 text-zinc-200">
        <ImageIcon className="h-6 w-6" />
      </div>

      <h2 className="text-base font-medium text-zinc-100 text-center">{title}</h2>
      <p className="mt-1.5 text-sm text-zinc-400 text-center max-w-md">{subtitle}</p>

      <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={() => imageInputRef.current?.click()}
          className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-white transition-colors cursor-pointer"
        >
          <Upload className="h-4 w-4" />
          {multiple ? 'Select Photos' : 'Select Photo'}
        </button>

        {onProfileFile && (
          <button
            type="button"
            onClick={() => profileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-600 bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-200 hover:bg-zinc-700 transition-colors cursor-pointer"
          >
            <FileJson className="h-4 w-4" />
            Load .patchy-profile.json
          </button>
        )}
      </div>

      <p className="mt-3 text-xs text-zinc-500">
        JPEG, PNG, WebP • 100% local in-browser processing
      </p>

      <input
        ref={imageInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
        multiple={multiple}
        className="hidden"
        onChange={(e) => {
          handleFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {onProfileFile && (
        <input
          ref={profileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
      )}
    </div>
  );
};

export type Role = "uploader" | "viewer";

export interface Organisation {
  id: string;
  name: string;
  role: Role;
}

export interface MeResponse {
  id: string;
  name: string;
  organisations: Organisation[];
}

export interface DocumentMetadata {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

export interface DocumentListResponse {
  documents: DocumentMetadata[];
}

export interface UploadResponse {
  document: DocumentMetadata;
}

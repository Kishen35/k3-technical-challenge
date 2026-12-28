import type { DocumentListResponse, MeResponse, UploadResponse } from "./types";

async function parseErrorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "error" in body) {
      const error = (body as { error?: unknown }).error;
      if (typeof error === "string" && error.trim().length > 0) {
        return error;
      }
    }
  } catch {
    // Fall through to a generic message when the response body is not JSON.
  }
  return `Request failed (HTTP ${response.status}).`;
}

export async function fetchMe(): Promise<MeResponse> {
  const response = await fetch("/api/me", { headers: { Accept: "application/json" } });
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }
  return (await response.json()) as MeResponse;
}

export async function fetchDocuments(orgId: string): Promise<DocumentListResponse> {
  const response = await fetch(`/api/orgs/${encodeURIComponent(orgId)}/documents`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }
  return (await response.json()) as DocumentListResponse;
}

export async function uploadDocument(orgId: string, file: File): Promise<UploadResponse> {
  const formData = new FormData();
  formData.append("file", file);

  const response = await fetch(`/api/orgs/${encodeURIComponent(orgId)}/documents`, {
    method: "POST",
    headers: { Accept: "application/json" },
    body: formData,
  });
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response));
  }
  return (await response.json()) as UploadResponse;
}

export function getDocumentDownloadUrl(orgId: string, documentId: string): string {
  return `/api/orgs/${encodeURIComponent(orgId)}/documents/${encodeURIComponent(documentId)}`;
}

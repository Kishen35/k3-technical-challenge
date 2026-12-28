import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { fetchDocuments, fetchMe, getDocumentDownloadUrl, uploadDocument } from "./api";
import type { DocumentMetadata, MeResponse, Role } from "./types";

type UploadState =
  | { status: "idle" }
  | {
      status: "pending" | "success" | "error";
      attemptId: number;
      orgId: string;
      fileName: string;
      message?: string;
    };

function roleLabel(role: Role): string {
  return role === "uploader" ? "Uploader" : "Viewer";
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function App() {
  const [profile, setProfile] = useState<MeResponse | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [selectedOrgId, setSelectedOrgId] = useState("");
  const [documents, setDocuments] = useState<DocumentMetadata[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [documentsError, setDocumentsError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadState, setUploadState] = useState<UploadState>({ status: "idle" });
  const uploadAttemptRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeOrgIdRef = useRef("");
  const profileRequestRef = useRef(0);
  const documentsRequestRef = useRef(0);

  const loadProfile = useCallback(async () => {
    const requestId = ++profileRequestRef.current;
    setProfileLoading(true);
    setProfileError(null);

    try {
      const data = await fetchMe();
      if (profileRequestRef.current !== requestId) return;
      setProfile(data);
      const preferred =
        data.organisations.find((org) => org.id === "org-a") ?? data.organisations[0];
      setSelectedOrgId(preferred?.id ?? "");
      setDocumentsLoading(Boolean(preferred));
    } catch (error: unknown) {
      if (profileRequestRef.current !== requestId) return;
      setProfile(null);
      setProfileError(error instanceof Error ? error.message : "Unable to load your profile.");
    } finally {
      if (profileRequestRef.current === requestId) {
        setProfileLoading(false);
      }
    }
  }, []);

  const loadDocuments = useCallback(async (orgId: string) => {
    const requestId = ++documentsRequestRef.current;
    setDocumentsLoading(true);
    setDocumentsError(null);

    try {
      const data = await fetchDocuments(orgId);
      if (documentsRequestRef.current !== requestId) return;
      setDocuments(data.documents);
    } catch (error: unknown) {
      if (documentsRequestRef.current !== requestId) return;
      setDocuments([]);
      setDocumentsError(error instanceof Error ? error.message : "Unable to load documents.");
    } finally {
      if (documentsRequestRef.current === requestId) {
        setDocumentsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadProfile();
    return () => {
      profileRequestRef.current += 1;
    };
  }, [loadProfile]);

  useEffect(() => {
    activeOrgIdRef.current = selectedOrgId;
    setSelectedFile(null);
    setUploadState({ status: "idle" });
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, [selectedOrgId]);

  useEffect(() => {
    if (!selectedOrgId) {
      documentsRequestRef.current += 1;
      setDocuments([]);
      setDocumentsError(null);
      setDocumentsLoading(false);
      return;
    }

    void loadDocuments(selectedOrgId);
    return () => {
      // Ignore any in-flight response once the selected organisation changes or the app unmounts.
      documentsRequestRef.current += 1;
    };
  }, [selectedOrgId, loadDocuments]);

  const organisations = profile?.organisations ?? [];
  const activeOrg = organisations.find((org) => org.id === selectedOrgId) ?? null;

  function selectOrganisation(orgId: string) {
    if (orgId === selectedOrgId) return;
    activeOrgIdRef.current = orgId;
    setSelectedOrgId(orgId);
    setDocuments([]);
    setDocumentsError(null);
    setDocumentsLoading(true);
  }

  async function handleUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeOrg || activeOrg.role !== "uploader") return;

    uploadAttemptRef.current += 1;
    const attemptId = uploadAttemptRef.current;
    const orgId = activeOrg.id;

    if (!selectedFile) {
      setUploadState({
        status: "error",
        attemptId,
        orgId,
        fileName: "",
        message: "Choose a file before uploading.",
      });
      return;
    }

    const file = selectedFile;
    setUploadState({
      status: "pending",
      attemptId,
      orgId,
      fileName: file.name,
    });

    try {
      const result = await uploadDocument(orgId, file);
      if (activeOrgIdRef.current !== orgId) return;
      setUploadState({
        status: "success",
        attemptId,
        orgId,
        fileName: result.document.originalName,
        message: `Uploaded "${result.document.originalName}" to ${activeOrg.name}.`,
      });
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      void loadDocuments(orgId);
    } catch (error: unknown) {
      if (activeOrgIdRef.current !== orgId) return;
      const reason = error instanceof Error ? error.message : "Request failed.";
      setUploadState({
        status: "error",
        attemptId,
        orgId,
        fileName: file.name,
        message: `Upload failed: ${reason}`,
      });
    }
  }

  const uploadPending = uploadState.status === "pending";
  const visibleUploadState =
    activeOrg && uploadState.status !== "idle" && uploadState.orgId === activeOrg.id
      ? uploadState
      : null;

  return (
    <div className="page">
      <header className="topbar">
        <div>
          <h1>K3 Client Document Portal</h1>
          {profile ? (
            <p className="muted" data-testid="signed-in-user">
              Signed in as {profile.name}
            </p>
          ) : null}
        </div>
      </header>

      <main className="container">
        {profileLoading ? (
          <section className="card" aria-label="Loading profile">
            <p className="muted" data-testid="profile-loading">
              Loading your organisations...
            </p>
          </section>
        ) : profileError ? (
          <section className="card" aria-label="Profile error">
            <div className="alert alert-error" role="alert" data-testid="profile-error">
              Could not load your profile: {profileError}
            </div>
            <div>
              <button type="button" className="btn-secondary" onClick={() => void loadProfile()}>
                Retry
              </button>
            </div>
          </section>
        ) : profile ? (
          <>
            <section className="card" aria-labelledby="organisation-heading">
              <div className="section-header">
                <h2 id="organisation-heading">Organisation</h2>
                {activeOrg ? (
                  <span className={`role-pill role-${activeOrg.role}`} data-testid="current-role">
                    Role: {roleLabel(activeOrg.role)}
                  </span>
                ) : null}
              </div>

              {activeOrg ? (
                <p className="muted">
                  Selected organisation:{" "}
                  <strong className="org-name" data-testid="current-organisation">
                    {activeOrg.name}
                  </strong>
                </p>
              ) : null}

              {organisations.length > 0 ? (
                <fieldset className="org-switcher">
                  <legend className="sr-only">Switch organisation</legend>
                  {organisations.map((org) => {
                    const isActive = org.id === selectedOrgId;
                    return (
                      <button
                        key={org.id}
                        type="button"
                        className={`org-switch ${isActive ? "is-active" : ""}`}
                        aria-pressed={isActive}
                        data-testid={`org-switch-${org.id}`}
                        onClick={() => selectOrganisation(org.id)}
                      >
                        <span>{org.name}</span>
                        <span className={`role-pill role-${org.role}`}>{roleLabel(org.role)}</span>
                      </button>
                    );
                  })}
                </fieldset>
              ) : (
                <p className="muted" data-testid="no-organisations">
                  No organisations are available for this user.
                </p>
              )}
            </section>

            {activeOrg ? (
              <>
                <section className="card" aria-labelledby="upload-heading">
                  <h2 id="upload-heading">Upload document</h2>
                  {activeOrg.role === "uploader" ? (
                    <form className="upload-form" data-testid="upload-form" onSubmit={handleUpload}>
                      <div className="upload-controls">
                        <label htmlFor="document-file">Choose document file</label>
                        <input
                          id="document-file"
                          ref={fileInputRef}
                          type="file"
                          data-testid="document-file-input"
                          disabled={uploadPending}
                          onChange={(event) => setSelectedFile(event.target.files?.[0] ?? null)}
                        />
                        <button
                          type="submit"
                          className="btn-primary"
                          data-testid="upload-button"
                          disabled={uploadPending}
                        >
                          {uploadPending ? "Uploading..." : "Upload document"}
                        </button>
                      </div>
                      <p className="muted">
                        File types and size limits are validated by the server.
                      </p>
                    </form>
                  ) : (
                    <p className="viewer-notice" data-testid="viewer-notice">
                      Read-only access: you are a <strong>Viewer</strong> in {activeOrg.name}. You
                      can view and download documents, but only Uploaders can upload.
                    </p>
                  )}

                  {visibleUploadState ? (
                    <div
                      key={visibleUploadState.attemptId}
                      className={`alert ${
                        visibleUploadState.status === "error" ? "alert-error" : "alert-success"
                      }`}
                      role={visibleUploadState.status === "error" ? "alert" : "status"}
                      data-testid="upload-status"
                      data-status={visibleUploadState.status}
                    >
                      {visibleUploadState.status === "pending"
                        ? `Uploading "${visibleUploadState.fileName}"...`
                        : visibleUploadState.message}
                    </div>
                  ) : null}
                </section>

                <section className="card" aria-labelledby="documents-heading">
                  <div className="section-header">
                    <h2 id="documents-heading">{activeOrg.name} documents</h2>
                  </div>

                  {documentsLoading ? (
                    <p className="muted" data-testid="documents-loading">
                      Loading documents...
                    </p>
                  ) : documentsError ? (
                    <div className="stack">
                      <div className="alert alert-error" role="alert" data-testid="documents-error">
                        Could not load documents: {documentsError}
                      </div>
                      <div>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => void loadDocuments(activeOrg.id)}
                        >
                          Retry
                        </button>
                      </div>
                    </div>
                  ) : documents.length === 0 ? (
                    <p className="muted" data-testid="documents-empty">
                      No documents have been uploaded to {activeOrg.name} yet.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table data-testid="document-list">
                        <caption className="sr-only">Documents in {activeOrg.name}</caption>
                        <thead>
                          <tr>
                            <th scope="col">Name</th>
                            <th scope="col">Type</th>
                            <th scope="col">Size</th>
                            <th scope="col">Uploaded</th>
                            <th scope="col">Download</th>
                          </tr>
                        </thead>
                        <tbody>
                          {documents.map((doc) => (
                            <tr key={doc.id} data-testid={`document-row-${doc.id}`}>
                              <th scope="row">{doc.originalName}</th>
                              <td>{doc.mimeType}</td>
                              <td>{formatFileSize(doc.sizeBytes)}</td>
                              <td>{formatDateTime(doc.createdAt)}</td>
                              <td>
                                <a
                                  className="download-link"
                                  href={getDocumentDownloadUrl(activeOrg.id, doc.id)}
                                  aria-label={`Download ${doc.originalName}`}
                                  data-testid={`document-download-${doc.id}`}
                                >
                                  Download
                                </a>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </>
            ) : (
              <section className="card" aria-label="No organisations">
                <p className="muted" data-testid="no-organisations">
                  No organisations are available for this user.
                </p>
              </section>
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}

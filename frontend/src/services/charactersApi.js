/**
 * API client for administrator-managed 3D character assets (/api/characters).
 * Zero Three.js dependencies — safe to import from main bundle pages and modals.
 */
import axios from "axios";
import api from "./api";
import { readToken, tokenSecondsLeft } from "./session";

const BASE = import.meta.env.VITE_API_URL || "";

function optionalAuthHeaders() {
  const token = readToken();
  if (token && (tokenSecondsLeft(token) ?? 0) > 0) {
    return { Authorization: `Bearer ${token}` };
  }
  return {};
}

export async function fetchCharacters({ signal } = {}) {
  const { data } = await axios.get(`${BASE}/api/characters`, {
    headers: optionalAuthHeaders(),
    signal,
  });
  return Array.isArray(data?.items) ? data.items : [];
}

export async function fetchCharacter(characterId, { signal } = {}) {
  const { data } = await axios.get(`${BASE}/api/characters/${encodeURIComponent(characterId)}`, {
    headers: optionalAuthHeaders(),
    signal,
  });
  return data;
}

export async function createCharacter(formData, { onUploadProgress, signal } = {}) {
  const { data } = await api.post("/api/characters", formData, {
    headers: { "Content-Type": "multipart/form-data" },
    onUploadProgress,
    signal,
  });
  return data;
}

export async function updateCharacter(characterId, payload) {
  const { data } = await api.patch(`/api/characters/${encodeURIComponent(characterId)}`, payload);
  return data;
}

export async function deleteCharacter(characterId) {
  const { data } = await api.delete(`/api/characters/${encodeURIComponent(characterId)}`);
  return data;
}

export async function uploadCharacterThumbnail(characterId, blob, filename = "thumbnail.jpg") {
  const form = new FormData();
  form.append("file", blob, filename);
  const { data } = await api.post(
    `/api/characters/${encodeURIComponent(characterId)}/thumbnail`,
    form,
    { headers: { "Content-Type": "multipart/form-data" } },
  );
  return data;
}

export async function createCharacterDownloadLink(characterId, filename = null) {
  const query = filename ? `?file=${encodeURIComponent(filename)}` : "";
  const { data } = await api.post(
    `/api/characters/${encodeURIComponent(characterId)}/download-link${query}`,
  );
  return data;
}

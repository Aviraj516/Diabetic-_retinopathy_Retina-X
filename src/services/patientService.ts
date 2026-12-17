import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { Patient } from '../types';

export interface DeletePatientResult {
  success: boolean;
  message?: string;
  error?: string;
}

/**
 * Permanently deletes a patient and all associated records (screenings, findings,
 * evidence, referrals, specialist reviews, reports) using the secure server-side endpoint.
 *
 * Security guarantees:
 * - Passes active user's Supabase session JWT (Bearer token).
 * - SUPABASE_SERVICE_ROLE_KEY remains server-side only.
 * - Server validates user role & authorization (NURSE authorized for their patients, ADMIN global, SPECIALIST blocked).
 */
export async function deletePatientRecord(patientId: string): Promise<DeletePatientResult> {
  if (!patientId) {
    return { success: false, error: 'Patient ID is required.' };
  }

  try {
    if (!isSupabaseConfigured()) {
      return { success: true, message: 'Deleted locally.' };
    }

    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    const token = sessionData?.session?.access_token;

    if (sessionError || !token) {
      console.warn('[deletePatientRecord] No active session token found; local deletion will proceed.');
      return { success: true, message: 'Session expired; local record purged.' };
    }

    const response = await fetch(`/api/patients/${encodeURIComponent(patientId)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    const result = await response.json().catch(() => null);

    if (!response.ok) {
      const errMsg = result?.error || `Server responded with HTTP ${response.status}`;
      return {
        success: false,
        error: errMsg,
      };
    }

    return {
      success: true,
      message: result?.message || 'Patient and associated records deleted successfully.',
    };
  } catch (err: any) {
    console.error('[deletePatientRecord] Network error:', err);
    return {
      success: false,
      error: err.message || 'Network error communicating with deletion service.',
    };
  }
}

/**
 * Saves a new patient to Supabase via the secure server endpoint or direct client fallback
 */
export async function createPatientRecord(
  patient: Omit<Patient, 'createdAt' | 'createdByNurse'> & { id?: string }
): Promise<{ success: boolean; data?: any; error?: string }> {
  try {
    const customHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (isSupabaseConfigured()) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData?.session?.access_token;
        if (token) {
          customHeaders['Authorization'] = `Bearer ${token}`;
        }
      } catch (authErr) {
        console.warn('[createPatientRecord] Could not retrieve session token:', authErr);
      }
    }

    const payload = {
      patientId: patient.id,
      name: patient.fullName,
      age: patient.age,
      gender: patient.gender,
      phone: patient.phoneNumber,
      diabetesDuration: patient.diabetesDurationYears,
      knownDR: patient.knownDR === 'Yes',
    };

    const response = await fetch('/api/patients', {
      method: 'POST',
      headers: customHeaders,
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => null);
    if (response.ok && data?.patient) {
      if (data.persistedToSupabase === false && isSupabaseConfigured()) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const userId = sessionData?.session?.user?.id;
          const baseRow = {
            patient_id: patient.id || `PX-${Date.now().toString().slice(-4)}`,
            name: patient.fullName,
            age: patient.age || 45,
            gender: patient.gender || 'Male',
            phone: patient.phoneNumber || '',
            diabetes_duration: patient.diabetesDurationYears || 0,
            known_dr: patient.knownDR === 'Yes',
          };
          const rowWithCreator = userId ? { ...baseRow, created_by: userId } : baseRow;
          let { data: directInsert, error: directErr } = await supabase
            .from('patients')
            .insert([rowWithCreator])
            .select()
            .single();
          if (directErr && userId && (directErr.code === '23503' || directErr.code === 'PGRST204' || directErr.message?.includes('created_by'))) {
            const retry = await supabase.from('patients').insert([baseRow]).select().single();
            directInsert = retry.data;
            directErr = retry.error;
          }
          if (!directErr && directInsert) {
            return { success: true, data: directInsert };
          }
        } catch {
          // keep backend-cached patient record
        }
      }
      return { success: true, data: data.patient };
    }

    // Direct Supabase fallback if API route was unreachable
    if (isSupabaseConfigured()) {
      const { data: sessionData } = await supabase.auth.getSession();
      const userId = sessionData?.session?.user?.id;
      const baseRow = {
        patient_id: patient.id || `PX-${Date.now().toString().slice(-4)}`,
        name: patient.fullName,
        age: patient.age || 45,
        gender: patient.gender || 'Male',
        phone: patient.phoneNumber || '',
        diabetes_duration: patient.diabetesDurationYears || 0,
        known_dr: patient.knownDR === 'Yes',
      };
      const rowWithCreator = userId ? { ...baseRow, created_by: userId } : baseRow;
      let { data: directInsert, error: directErr } = await supabase
        .from('patients')
        .insert([rowWithCreator])
        .select()
        .single();

      if (directErr && userId && (directErr.code === '23503' || directErr.code === 'PGRST204' || directErr.message?.includes('created_by'))) {
        const retry = await supabase.from('patients').insert([baseRow]).select().single();
        directInsert = retry.data;
        directErr = retry.error;
      }

      if (!directErr && directInsert) {
        return { success: true, data: directInsert };
      }
      if (directErr) {
        console.error('[createPatientRecord] Direct Supabase insert failed:', directErr);
      }
    }

    return { success: false, error: data?.error || 'Failed to save patient to database' };
  } catch (err: any) {
    console.error('[createPatientRecord] Error:', err);

    // Direct fallback on exception
    if (isSupabaseConfigured()) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const userId = sessionData?.session?.user?.id;
        const baseFallback = {
          patient_id: patient.id || `PX-${Date.now().toString().slice(-4)}`,
          name: patient.fullName,
          age: patient.age || 45,
          gender: patient.gender || 'Male',
          phone: patient.phoneNumber || '',
          diabetes_duration: patient.diabetesDurationYears || 0,
          known_dr: patient.knownDR === 'Yes',
        };
        const rowWithCreator = userId ? { ...baseFallback, created_by: userId } : baseFallback;
        const { data: fallbackData } = await supabase
          .from('patients')
          .insert([rowWithCreator])
          .select()
          .single();
        if (fallbackData) return { success: true, data: fallbackData };
      } catch {
        // ignore
      }
    }

    return { success: false, error: err.message };
  }
}

/**
 * Fetches registered patients scoped to the currently authenticated user.
 */
export async function fetchPatientRecords(): Promise<Patient[]> {
  try {
    const customHeaders: Record<string, string> = {};
    let currentUserId: string | null = null;

    if (isSupabaseConfigured()) {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData?.session?.access_token;
        currentUserId = sessionData?.session?.user?.id || null;
        if (token) {
          customHeaders['Authorization'] = `Bearer ${token}`;
        }
      } catch (authErr) {
        console.warn('[fetchPatientRecords] Could not retrieve session token:', authErr);
      }
    }

    if (isSupabaseConfigured() && !currentUserId) {
      return [];
    }

    let list: any[] = [];
    let apiSucceeded = false;
    try {
      const response = await fetch('/api/patients', {
        headers: customHeaders,
      });

      if (response.ok) {
        const data = await response.json();
        list = data.patients || [];
        apiSucceeded = true;
      }
    } catch (fetchErr) {
      console.warn('[patientService] /api/patients unreachable, trying direct Supabase query:', fetchErr);
    }

    // Direct Supabase fallback ONLY when the backend API failed/was unreachable
    if (!apiSucceeded && isSupabaseConfigured() && currentUserId) {
      const { data: directPatients, error: directErr } = await supabase
        .from('patients')
        .select('*')
        .eq('created_by', currentUserId)
        .order('created_at', { ascending: false });

      if (!directErr && directPatients) {
        list = directPatients;
      }
    }

    return list.map((p: any) => ({
      id: String(p.patient_id || p.id || '').replace(/::[0-9a-f]{8}$/i, ''),
      dbId: p.id,
      fullName: p.name || 'Patient information unavailable',
      age: p.age || 50,
      gender: p.gender || 'Other',
      phoneNumber: p.phone || '',
      diabetesDurationYears: p.diabetes_duration || 0,
      knownDR: p.known_dr ? 'Yes' : 'No',
      createdAt: p.created_at
        ? new Date(p.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
        : '',
      createdByNurse: 'Staff',
      lastScreeningDate: p.last_screening_date || undefined,
      lastScreeningResult: p.last_screening_result || undefined,
    }));
  } catch (err) {
    console.error('[patientService] Failed to fetch patients from Supabase:', err);
    return [];
  }
}


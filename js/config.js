// ============================================================================
// CONFIGURACIÓN · lo único que tienes que editar
// Supabase → Project Settings → API (o "API Keys")
// ============================================================================

export const SUPABASE_URL = 'https://TU-PROYECTO.supabase.co';
export const SUPABASE_ANON_KEY = 'TU-ANON-KEY';

// La anon key (o la nueva "publishable key", sb_publishable_...) es pública por
// diseño: puede ir en el repositorio. La protección la dan las reglas de
// schema.sql. NUNCA pongas aquí la service_role ni una clave sb_secret_...

export const isConfigured =
  !SUPABASE_URL.includes('TU-PROYECTO') && !SUPABASE_ANON_KEY.includes('TU-ANON-KEY');

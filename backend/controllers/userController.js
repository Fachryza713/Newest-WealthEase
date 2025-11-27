import { supabase } from '../config/supabaseClient.js';

// Helper to get user_id from request
const getUserId = (req) => {
  return req.user?.userId || req.user?.email || req.user?.id || null;
};

export const getCurrentUser = async (req, res) => {
  try {
    const tokenUser = req.user;

    if (!tokenUser) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    const userId = getUserId(req);
    const email = tokenUser.email || 'unknown@example.com';
    const name = tokenUser.name || email.split('@')[0];
    const role = tokenUser.role || 'user';

    // Try to get user from database
    const { data: dbUser, error } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .single();

    if (error && error.code !== 'PGRST116') {
      // PGRST116 = no rows returned, which is OK for new users
      console.error('Supabase query error:', error);
    }

    // If user exists in DB, use DB data; otherwise use token data
    const user = dbUser || {
      id: userId,
      email,
      name,
      role,
      theme: 'light',
    };

    // If user doesn't exist in DB, create them
    if (!dbUser) {
      const { error: insertError } = await supabase
        .from('users')
        .insert({
          id: userId,
          email,
          name,
          role,
          theme: 'light',
        });

      if (insertError) {
        console.error('Failed to create user:', insertError);
        // Continue anyway with token data
      }
    }

    res.json({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

export const updateTheme = async (req, res) => {
  try {
    const { theme } = req.body;
    const userId = getUserId(req);

    if (!userId) {
      return res.status(401).json({ error: 'User not authenticated' });
    }

    if (!theme || !['light', 'dark'].includes(theme)) {
      return res.status(400).json({ error: 'theme must be "light" or "dark"' });
    }

    // Update theme in database
    const { data, error } = await supabase
      .from('users')
      .update({
        theme,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId)
      .select()
      .single();

    if (error) {
      // If user doesn't exist, create them
      if (error.code === 'PGRST116') {
        const { error: insertError } = await supabase
          .from('users')
          .insert({
            id: userId,
            email: req.user?.email || 'unknown@example.com',
            name: req.user?.name || 'User',
            role: req.user?.role || 'user',
            theme,
          });

        if (insertError) {
          console.error('Failed to create user:', insertError);
          return res.status(500).json({ error: 'Failed to save theme' });
        }

        return res.json({ success: true, theme });
      }

      console.error('Supabase update error:', error);
      return res.status(500).json({ error: 'Failed to save theme' });
    }

    res.json({ success: true, theme: data.theme });
  } catch (error) {
    console.error('Update theme error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

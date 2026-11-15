import { getAdminUserFromRequest } from '../../src/services/auth.service.js';
import { getAdminProjects } from '../../src/services/project.service.js';
import { getAdminSettings } from '../../src/services/settings.service.js';
import { getEnquiries } from '../../src/services/enquiry.service.js';
import { getActivityMetrics } from '../../src/services/activity.service.js';

export default async function handler(req, res) {
  // Admin session responses are strictly private and uncacheable
  res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const user = getAdminUserFromRequest(req);
  if (!user) {
    return res.status(200).json({ authenticated: false });
  }

  try {
    const [projectsSettled, settingsSettled, enquiriesSettled, activitySettled] = await Promise.allSettled([
      getAdminProjects(), // strict read: include hidden drafts, throw on DB outage
      getAdminSettings(), // strict read: throw on DB outage
      getEnquiries(500),
      getActivityMetrics()
    ]);

    // Critical dependencies: projects and studio settings
    if (projectsSettled.status === 'rejected' || settingsSettled.status === 'rejected') {
      const criticalErr = projectsSettled.status === 'rejected' ? projectsSettled.reason : settingsSettled.reason;
      console.error('Critical workspace dependency failure during session load:', criticalErr);
      const statusCode = criticalErr?.status && (criticalErr.status === 503 || criticalErr.status === 500)
        ? criticalErr.status
        : 500;
      return res.status(statusCode).json({
        error: criticalErr?.status === 503
          ? 'Database service is temporarily unavailable.'
          : 'Failed to load studio administration workspace.'
      });
    }

    const projects = projectsSettled.value;
    const settings = settingsSettled.value;
    const enquiries = enquiriesSettled.status === 'fulfilled' ? enquiriesSettled.value : null;
    const activity = activitySettled.status === 'fulfilled' ? activitySettled.value : null;

    if (enquiriesSettled.status === 'rejected') {
      console.warn('Enquiries dependency failed during session load:', enquiriesSettled.reason?.message || enquiriesSettled.reason);
    }
    if (activitySettled.status === 'rejected') {
      console.warn('Activity dependency failed during session load:', activitySettled.reason?.message || activitySettled.reason);
    }

    return res.status(200).json({
      authenticated: true,
      user: {
        username: user.sub,
        role: user.role
      },
      projects,
      settings,
      enquiries,
      activity,
      availability: {
        projects: 'available',
        settings: 'available',
        enquiries: enquiriesSettled.status === 'fulfilled' ? 'available' : 'unavailable',
        activity: activitySettled.status === 'fulfilled' ? 'available' : 'unavailable'
      }
    });
  } catch (err) {
    console.error('Session load error:', err);
    return res.status(500).json({ error: 'Failed to load studio administration workspace.' });
  }
}

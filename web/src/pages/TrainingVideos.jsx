/* Training Videos — short how-to videos for staff, watchable in-app after
 * login. Static (no API): the MP4s are served from web/public/training/.
 * Add a new entry to VIDEOS to publish another video. */
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { IconPlay } from '../components/ui/Icons.jsx';

const VIDEOS = [
    {
        src: '/training-media/celebrations.mp4',
        tag: 'CRM',
        title: 'Birthday & Anniversary Celebrations',
        desc: 'Clear your backlog, wish customers and upload a photo — and see how it grows your score.',
    },
    {
        src: '/training-media/customer-reference.mp4',
        tag: 'CRM',
        title: 'Add a Customer Reference',
        desc: 'How to log a walk-in customer reference, step by step — from login to save.',
    },
];

export default function TrainingVideos() {
    usePageHeaderSet({
        label: 'Help',
        title: 'Training Videos',
        tag: 'Short how-to guides — watch any time.',
    });

    return (
        <div className="page">
            <div style={{ maxWidth: 1280, margin: '0 auto', padding: '4px 0 32px' }}>
                <div style={{
                    display: 'grid', gap: 26,
                    gridTemplateColumns: 'repeat(auto-fit, minmax(440px, 1fr))',
                }}>
                    {VIDEOS.map((v) => (
                        <article key={v.src} style={{
                            background: '#fff', border: '1px solid rgba(99,102,241,0.16)', borderRadius: 18,
                            overflow: 'hidden', boxShadow: '0 12px 32px rgba(20,20,60,0.07)',
                        }}>
                            <video
                                controls
                                preload="metadata"
                                playsInline
                                style={{ width: '100%', display: 'block', aspectRatio: '16 / 9', background: '#0b1020' }}
                            >
                                <source src={v.src} type="video/mp4" />
                                Your browser can’t play this video.
                            </video>
                            <div style={{ padding: '16px 22px 20px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                                    <span style={{
                                        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 11px',
                                        borderRadius: 999, background: 'rgba(99,102,241,0.12)', color: '#4f46e5',
                                        fontSize: 12, fontWeight: 600, letterSpacing: 1, textTransform: 'uppercase',
                                    }}>
                                        <IconPlay size={11} /> {v.tag}
                                    </span>
                                </div>
                                <h3 style={{ margin: '0 0 5px', fontWeight: 600, fontSize: 21, color: '#15182b', letterSpacing: 0.2 }}>
                                    {v.title}
                                </h3>
                                <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: '#5b6478' }}>
                                    {v.desc}
                                </p>
                            </div>
                        </article>
                    ))}
                </div>
            </div>
        </div>
    );
}

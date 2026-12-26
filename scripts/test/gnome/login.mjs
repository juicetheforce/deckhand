/**
 * The logind and the display manager a headless GNOME locks itself with
 * (scripts/test/headless-gnome.mjs), on that GNOME's own bus: GNOME Shell offers
 * a lock screen only where org.gnome.DisplayManager answers, locks and unlocks
 * on its session's Lock and Unlock signals, and says so back with
 * SetLockedHint. So LockedHint here is GNOME's own word, and
 * src/services/session-lock.ts reads the same session.
 *
 * lock() and activate() set what is said by hand, as scripts/test/fake-logind.mjs
 * does, with no lock screen; ask() is what `loginctl lock-session` does.
 */
import dbus from 'dbus-next';

const { Interface, ACCESS_READ } = dbus.interface;
const LOGIN = '/org/freedesktop/login1';
export const SESSION_ID = '2';
const SESSION_PATH = `${LOGIN}/session/_3${SESSION_ID}`;

const read = (signature) => ({ signature, access: ACCESS_READ });

class Session extends Interface {
  LockedHint = false;
  Active = true;
  Id = SESSION_ID;
  Name = 'test';
  State = 'active';
  Class = 'user';
  Type = 'wayland';
  Remote = false;
  IdleHint = false;
  /** Told each time GNOME says whether it is locked. */
  said = () => undefined;

  SetLockedHint(locked) {
    this.LockedHint = locked;
    Interface.emitPropertiesChanged(this, { LockedHint: locked }, []);
    this.said(locked);
  }
  Lock() {}
  Unlock() {}
}
Session.configureMembers({
  properties: { LockedHint: read('b'), Active: read('b'), Id: read('s'), Name: read('s'), State: read('s'), Class: read('s'), Type: read('s'), Remote: read('b'), IdleHint: read('b') },
  methods: { SetLockedHint: { inSignature: 'b', outSignature: '' } },
  signals: { Lock: { signature: '' }, Unlock: { signature: '' } },
});

class User extends Interface {
  Display = [SESSION_ID, SESSION_PATH];
  UID = process.getuid();
}
User.configureMembers({ properties: { Display: read('(so)'), UID: read('u') } });

/** Without Inhibit, which answers with an open file: GNOME Shell logs that it could not, and goes on. */
class Manager extends Interface {
  GetUser(uid) {
    return `${LOGIN}/user/_${uid}`;
  }
  GetSession() {
    return SESSION_PATH;
  }
  ListSessions() {
    return [[SESSION_ID, process.getuid(), 'test', 'seat0', SESSION_PATH]];
  }
}
Manager.configureMembers({
  methods: {
    GetUser: { inSignature: 'u', outSignature: 'o' },
    GetSession: { inSignature: 's', outSignature: 'o' },
    ListSessions: { inSignature: '', outSignature: 'a(susso)' },
  },
});

class DisplayManager extends Interface {
  Version = '50.0';
}
DisplayManager.configureMembers({ properties: { Version: read('s') } });

export async function startLogin(bus) {
  const session = new Session('org.freedesktop.login1.Session');
  bus.export(LOGIN, new Manager('org.freedesktop.login1.Manager'));
  bus.export(`${LOGIN}/user/_${process.getuid()}`, new User('org.freedesktop.login1.User'));
  bus.export(SESSION_PATH, session);
  bus.export('/org/gnome/DisplayManager/Manager', new DisplayManager('org.gnome.DisplayManager.Manager'));
  await bus.requestName('org.freedesktop.login1', 0);
  await bus.requestName('org.gnome.DisplayManager', 0);
  return {
    locked: () => session.LockedHint,
    /** Ask GNOME to lock or unlock itself; true once it says it has. */
    ask(lock, within = 8000) {
      if (session.LockedHint === lock) return Promise.resolve(true);
      return new Promise((resolve) => {
        const end = (done) => {
          clearTimeout(deadline);
          session.said = () => undefined;
          resolve(done);
        };
        const deadline = setTimeout(() => end(false), within);
        session.said = (locked) => locked === lock && end(true);
        if (lock) session.Lock();
        else session.Unlock();
      });
    },
    lock(locked) {
      session.LockedHint = locked;
      Interface.emitPropertiesChanged(session, { LockedHint: locked }, []);
    },
    activate(active) {
      session.Active = active;
      Interface.emitPropertiesChanged(session, { Active: active }, []);
    },
  };
}

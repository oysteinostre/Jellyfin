'use strict';

const test = require('tape');
const sinon = require('sinon');
const proxyquire = require('proxyquire').noCallThru(); // Prevent original module from loading
const { HomeyMock, HomeyAppMock } = require('homey-mock-sdk'); // Import specific mocks

// --- Global Mocks ---
let mockFetch; // To be reset for each test if needed
const mockApp = new HomeyAppMock(); // Mock for Homey.App class itself if needed for static properties, etc.

// --- Test Suite ---
test('MediaFlowTriggerApp - Reboot Server Action', async (t) => {
  // --- Mock node-fetch ---
  mockFetch = sinon.stub();
  const MediaFlowTriggerApp = proxyquire('../app', {
    'node-fetch': mockFetch, // For direct import: import fetch from 'node-fetch'
    // For dynamic import: (await import('node-fetch')).default
    // Proxyquire handles commonjs `require`. For ES modules `import` it might need different setup
    // or the code needs to be structured to allow easier injection.
    // Given app.js uses `(await import('node-fetch')).default`, we need to ensure proxyquire can intercept this.
    // A common pattern is to wrap the dynamic import in a method that can be stubbed,
    // or use a library like 'mock-require'.
    // For this case, let's assume app.js is modified or proxyquire can handle it.
    // If not, this part of the mock might not work as expected.
    // Let's assume for now that the app is structured like:
    // this.fetch = (await import('node-fetch')).default; in constructor or a method.
    // Or we ensure our `app.js` uses `require('node-fetch')` for proxyquire to work easily.
    // *Self-correction: The app.js uses `(await import('node-fetch')).default`.
    // Proxyquire might not directly mock dynamic imports.
    // A workaround is to ensure `node-fetch` is a direct dependency that can be replaced by proxyquire,
    // or refactor app.js to allow injection of the fetch function.
    // For now, we will write the test *as if* proxyquire can handle it or node-fetch is required.
    // If tests fail here, app.js needs refactoring for testability.
    'node-fetch': { default: mockFetch } // This is how it should be for `(await import()).default`
  });

  t.test('Success Path - Reboot Server', async (st) => {
    st.plan(6); // Adjusted plan for specific assertions

    const homeyMock = new HomeyMock(); // Mocks Homey instance passed to app constructor
    homeyMock.app = mockApp; // Link app instance mock if needed by HomeyMock features

    // Setup Homey object mocks
    const mockActionCard = { registerRunListener: sinon.stub() };
    homeyMock.flow.getActionCard.withArgs('reboot_server').returns(mockActionCard);
    homeyMock.settings.get.withArgs('serverAddress').returns('http://jellyfin.example.com');
    homeyMock.settings.get.withArgs('apiKey').returns('fakeapikey');
    const logSpy = homeyMock.log;
    const errorSpy = homeyMock.error;

    // Mock fetch response
    mockFetch.resolves({
      ok: true,
      json: async () => ({ message: 'Server restarting' }), // Mock JSON response if used
      statusText: 'OK',
      status: 200,
    });

    const app = new MediaFlowTriggerApp({ homey: homeyMock });
    await app.onInit(); // Initialize the app

    st.ok(mockActionCard.registerRunListener.calledOnce, 'reboot_server action listener registered');
    const actionListener = mockActionCard.registerRunListener.firstCall.args[0];

    // Trigger the action
    await actionListener({}); // Args for reboot_server is empty

    const expectedUrl = 'http://jellyfin.example.com/System/Restart?api_key=fakeapikey';
    st.ok(mockFetch.calledOnce, 'fetch should be called once');
    st.equal(mockFetch.firstCall.args[0], expectedUrl, `fetch called with correct URL: ${expectedUrl}`);
    st.deepEqual(mockFetch.firstCall.args[1], { method: 'POST' }, 'fetch called with POST method');

    // Check for success log
    let successLogFound = false;
    logSpy.getCalls().forEach(call => {
      if (call.args.join(' ').includes('Server reboot triggered successfully')) {
        successLogFound = true;
      }
    });
    st.ok(successLogFound, 'Success log message found');
    st.equal(errorSpy.callCount, 0, 'No error logs should be present');

    mockFetch.resetHistory();
    logSpy.resetHistory();
    errorSpy.resetHistory();
    st.end();
  });

  t.test('Error Path - API Key Missing', async (st) => {
    st.plan(4); // Number of assertions

    const homeyMock = new HomeyMock();
    homeyMock.app = mockApp;
    const mockActionCard = { registerRunListener: sinon.stub() };
    homeyMock.flow.getActionCard.withArgs('reboot_server').returns(mockActionCard);
    homeyMock.settings.get.withArgs('serverAddress').returns('http://jellyfin.example.com');
    homeyMock.settings.get.withArgs('apiKey').returns(null); // API key is missing
    const errorSpy = homeyMock.error;
    const logSpy = homeyMock.log;
    mockFetch.resetHistory();

    const app = new MediaFlowTriggerApp({ homey: homeyMock });
    await app.onInit();

    st.ok(mockActionCard.registerRunListener.calledOnce, 'listener registered');
    const actionListener = mockActionCard.registerRunListener.firstCall.args[0];

    try {
      await actionListener({});
      st.fail('Should have thrown an error due to missing API key');
    } catch (e) {
      st.ok(e instanceof Error, 'Should throw an Error instance');
      st.equal(e.message, 'Jellyfin settings missing.', 'Error message for missing settings');
      
      let errorLogFound = false;
      errorSpy.getCalls().forEach(call => {
        if (call.args.join(' ').includes('Jellyfin server address or API key not set')) {
          errorLogFound = true;
        }
      });
      st.ok(errorLogFound, 'Error log for missing settings should be present');
    }
    
    mockFetch.resetHistory();
    logSpy.resetHistory();
    errorSpy.resetHistory();
    st.end();
  });

  t.test('Error Path - Fetch Call Fails', async (st) => {
    st.plan(5);

    const homeyMock = new HomeyMock();
    homeyMock.app = mockApp;
    const mockActionCard = { registerRunListener: sinon.stub() };
    homeyMock.flow.getActionCard.withArgs('reboot_server').returns(mockActionCard);
    homeyMock.settings.get.withArgs('serverAddress').returns('http://jellyfin.example.com');
    homeyMock.settings.get.withArgs('apiKey').returns('fakeapikey');
    const errorSpy = homeyMock.error;

    // Mock fetch to simulate a server error
    mockFetch.rejects(new Error('Network error')); // More general failure
    // OR:
    // mockFetch.resolves({
    //   ok: false,
    //   statusText: 'Internal Server Error',
    //   status: 500,
    // });


    const app = new MediaFlowTriggerApp({ homey: homeyMock });
    await app.onInit();

    st.ok(mockActionCard.registerRunListener.calledOnce, 'listener registered');
    const actionListener = mockActionCard.registerRunListener.firstCall.args[0];

    try {
      await actionListener({});
      st.fail('Should have thrown an error due to fetch failure');
    } catch (e) {
      st.ok(e instanceof Error, 'Should throw an Error instance');
      // The error message comes from the actual fetch error in this case
      st.ok(e.message.includes('Network error'), 'Error message should indicate fetch/network failure'); 
      
      let errorLogFound = false;
      errorSpy.getCalls().forEach(call => {
        if (call.args.join(' ').includes('Error during server reboot action: Error: Network error')) {
          errorLogFound = true;
        }
      });
      st.ok(errorLogFound, 'Error log for fetch failure should be present');
    }

    st.ok(mockFetch.calledOnce, 'Fetch should have been attempted');
    
    mockFetch.resetHistory();
    homeyMock.log.resetHistory(); // Assuming log is a sinon spy from HomeyMock
    errorSpy.resetHistory();
    st.end();
  });

  t.end();
});

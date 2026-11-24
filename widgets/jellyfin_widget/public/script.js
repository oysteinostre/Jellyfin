'use strict';

function onHomeyReady(Homey) {
    const itemsContainer = document.getElementById('items');

    // Turns the widget's settings into a query string for the widget API.
    function settingsQuery() {
        const settings = (typeof Homey.getSettings === 'function' && Homey.getSettings()) || {};
        const params = new URLSearchParams();
        if (settings.mediaType) params.set('mediaType', settings.mediaType);
        if (settings.count) params.set('count', String(settings.count));
        const library = settings.library;
        const libraryId = library && (library.id || (library.data && library.data.id));
        if (libraryId) params.set('library', libraryId);
        const text = params.toString();
        return text ? `?${text}` : '';
    }

    function fetchAndUpdateList() {
        Homey.api('GET', `/items${settingsQuery()}`, null)
            .then(items => {
                if (Array.isArray(items)) {
                    updateListDisplay(items);
                } else {
                    updateListDisplay(null, 'Invalid data received from Jellyfin');
                }
            })
            .catch(err => {
                updateListDisplay(null, `Error: ${err.message || 'Failed to fetch from Jellyfin'}`);
            });
    }

    function updateListDisplay(items, placeholderText = null) {
        itemsContainer.innerHTML = '';
        console.log('Widget items:', items);

        if (placeholderText) {
            const placeholderDiv = document.createElement('div');
            placeholderDiv.className = placeholderText.toLowerCase().includes('error') ? 'placeholder-text error-text' : 'placeholder-text';
            placeholderDiv.textContent = placeholderText;
            itemsContainer.appendChild(placeholderDiv);
        } else if (items && items.length > 0) {
            items.forEach(item => {
                const itemDiv = document.createElement('div');
                itemDiv.className = 'item';
                if (item.imageUrl) {
                    const img = document.createElement('img');
                    img.src = item.imageUrl;
                    img.alt = item.title || '';
                    img.className = 'item-image';
                    itemDiv.appendChild(img);
                }
                const titleDiv = document.createElement('div');
                titleDiv.className = 'item-title';
                titleDiv.textContent = item.title || '';
                itemDiv.appendChild(titleDiv);
                itemsContainer.appendChild(itemDiv);
            });
        } else {
            const placeholderDiv = document.createElement('div');
            placeholderDiv.className = 'placeholder-text';
            placeholderDiv.textContent = 'No recently added Jellyfin items found.';
            itemsContainer.appendChild(placeholderDiv);
        }
    }

    fetchAndUpdateList();

    // Explicitly disable reload functionality:
    Homey.ready({ height: 200 });
}
